//! The connection to the service: a Unix domain socket, or a named pipe on Windows.

use crate::bridge::{
    Args, Bridge, Done, Listener, Listeners, Payload, Subscription, WireError, lock,
};
use crate::frame::{FrameError, Header, Limits, read_frame, write_frame};
use crate::json::Bytes;
use std::collections::HashMap;
use std::io::{self, BufReader, BufWriter};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::mpsc::{self, Receiver, Sender};
use std::sync::{Arc, Mutex, Once};
use std::thread;
use std::time::Duration;

/// Where the service listens, and the word that lets this window in. The service sets both when it starts the window.
pub const SOCKET_VARIABLE: &str = "KLEIN_WINDOW_SOCKET";
pub const TOKEN_VARIABLE: &str = "KLEIN_WINDOW_TOKEN";

/// Reading is recursive, and a message can be nested deeply. Memory is only taken when it is used.
const READER_STACK: usize = 64 << 20;

enum Job {
    Write(Box<Header>, Vec<Bytes>),
    Mark(Sender<()>),
    Stop,
}

#[derive(Default)]
struct Calls {
    closed: bool,
    waiting: HashMap<u64, Done>,
    on_closed: Vec<Box<dyn FnOnce() + Send>>,
}

#[derive(Default)]
struct Shared {
    calls: Mutex<Calls>,
    listeners: Arc<Listeners>,
}

impl Shared {
    fn settle(&self, id: u64, answer: Result<Payload, WireError>) {
        let done = lock(&self.calls).waiting.remove(&id);
        if let Some(done) = done {
            done(answer);
        }
    }

    /// Fails what still waits, in the order it was asked, then tells whoever wanted to know.
    fn close(&self) {
        let (mut waiting, on_closed) = {
            let mut calls = lock(&self.calls);
            calls.closed = true;
            (
                calls.waiting.drain().collect::<Vec<_>>(),
                std::mem::take(&mut calls.on_closed),
            )
        };
        waiting.sort_by_key(|(id, _)| *id);
        for (_, done) in waiting {
            done(Err(WireError::Closed));
        }
        for tell in on_closed {
            tell();
        }
    }
}

/// Closes however its thread ends, a listener's panic included: a window that hears nothing must not look alive.
struct CloseAtEnd(Arc<Shared>, stream::Stream);

impl Drop for CloseAtEnd {
    fn drop(&mut self) {
        self.1.shutdown();
        self.0.close();
    }
}

/// Dropping it closes the connection once everything sent is written.
///
/// The service says nothing before the hello, which goes ahead of the first call or send: whoever listens before that
/// misses nothing.
pub struct SocketBridge {
    shared: Arc<Shared>,
    jobs: Sender<Job>,
    token: String,
    greeted: Once,
    next: AtomicU64,
}

impl SocketBridge {
    /// To the service that started this process.
    pub fn from_environment() -> io::Result<Self> {
        let missing =
            |name: &str| io::Error::new(io::ErrorKind::NotFound, format!("{name} is not set"));
        let path = std::env::var_os(SOCKET_VARIABLE).ok_or_else(|| missing(SOCKET_VARIABLE))?;
        let token = std::env::var(TOKEN_VARIABLE).map_err(|_| missing(TOKEN_VARIABLE))?;
        Self::connect(path.as_ref(), &token)
    }

    pub fn connect(path: &std::path::Path, token: &str) -> io::Result<Self> {
        Self::connect_within(path, token, Limits::default())
    }

    pub fn connect_within(path: &std::path::Path, token: &str, limits: Limits) -> io::Result<Self> {
        let stream = stream::Stream::connect(path)?;
        let shared = Arc::new(Shared::default());
        let (jobs, todo) = mpsc::channel();
        let (reading, writing) = (stream.try_clone()?, stream.try_clone()?);
        // Made before the threads, so that one that cannot start closes the other.
        let (read_end, write_end) = (
            CloseAtEnd(shared.clone(), stream.try_clone()?),
            CloseAtEnd(shared.clone(), stream),
        );
        thread::Builder::new()
            .name("klein-wire-read".into())
            .stack_size(READER_STACK)
            .spawn(move || {
                read(
                    BufReader::with_capacity(64 << 10, reading),
                    &read_end.0,
                    limits,
                )
            })?;
        thread::Builder::new()
            .name("klein-wire-write".into())
            .spawn(move || {
                write(
                    BufWriter::with_capacity(64 << 10, writing),
                    &todo,
                    &write_end.0,
                    limits,
                )
            })?;
        Ok(Self {
            shared,
            jobs,
            token: token.to_owned(),
            greeted: Once::new(),
            next: AtomicU64::new(1),
        })
    }

    /// Says hello now rather than with the first call.
    pub fn hello(&self) {
        self.greeted.call_once(|| {
            let hello = Header {
                t: "hello".into(),
                token: Some(self.token.clone()),
                ..Header::default()
            };
            let _ = self.jobs.send(Job::Write(Box::new(hello), Vec::new()));
        });
    }

    fn write(&self, header: Header, blobs: Vec<Bytes>) -> bool {
        self.hello();
        self.jobs.send(Job::Write(Box::new(header), blobs)).is_ok()
    }

    /// Runs once the connection is gone, on its thread; right away when it already is. The service hangs up when the
    /// window is to quit, and starts another if it still wants one.
    pub fn on_closed(&self, tell: impl FnOnce() + Send + 'static) {
        let mut calls = lock(&self.shared.calls);
        if calls.closed {
            drop(calls);
            tell();
        } else {
            calls.on_closed.push(Box::new(tell));
        }
    }
}

impl Drop for SocketBridge {
    fn drop(&mut self) {
        let _ = self.jobs.send(Job::Stop);
    }
}

impl Bridge for SocketBridge {
    fn call(&self, channel: &str, args: Args, done: Done) {
        let id = self.next.fetch_add(1, Ordering::Relaxed);
        {
            let mut calls = lock(&self.shared.calls);
            if calls.closed {
                drop(calls);
                return done(Err(WireError::Closed));
            }
            calls.waiting.insert(id, done);
        }
        let header = Header {
            t: "call".into(),
            id: Some(id),
            ch: Some(channel.to_owned()),
            args: Some(args.values),
            ..Header::default()
        };
        if !self.write(header, args.blobs) {
            self.shared.settle(id, Err(WireError::Closed));
        }
    }

    fn send(&self, channel: &str, args: Args) {
        let header = Header {
            t: "send".into(),
            ch: Some(channel.to_owned()),
            args: Some(args.values),
            ..Header::default()
        };
        self.write(header, args.blobs);
    }

    fn on(&self, channel: &str, listener: Listener) -> Subscription {
        self.shared.listeners.add(channel, listener)
    }

    fn drain(&self, timeout: Duration) -> bool {
        let (mark, reached) = mpsc::channel();
        self.jobs.send(Job::Mark(mark)).is_ok() && reached.recv_timeout(timeout).is_ok()
    }
}

/// Writing has a thread of its own, so that a service that is slow to read never holds up the window.
fn write(mut to: impl io::Write, todo: &Receiver<Job>, shared: &Shared, limits: Limits) {
    while let Ok(job) = todo.recv() {
        let (header, blobs) = match job {
            Job::Write(header, blobs) => (header, blobs),
            Job::Mark(mark) => {
                let _ = mark.send(());
                continue;
            }
            Job::Stop => return,
        };
        let id = header.id;
        match write_frame(&mut to, *header, &blobs, limits) {
            Ok(()) => {}
            // Nothing of it was written, so only this one fails.
            Err(FrameError::TooLarge | FrameError::Broken) => match id {
                Some(id) => shared.settle(id, Err(WireError::TooLarge)),
                None => eprintln!("Klein's window had something too large to send."),
            },
            Err(FrameError::Io(_)) => return,
        }
    }
}

fn read(mut from: impl io::Read, shared: &Shared, limits: Limits) {
    loop {
        let (header, blobs) = match read_frame(&mut from, limits) {
            Ok(Some(frame)) => frame,
            Ok(None) | Err(FrameError::Io(_)) => return,
            Err(FrameError::TooLarge) => {
                return eprintln!("Klein's service sent something too large.");
            }
            Err(FrameError::Broken) => {
                return eprintln!("Klein's service sent something that is no message.");
            }
        };
        match (header.t.as_str(), header.id, header.ch) {
            ("ok", Some(id), _) => shared.settle(
                id,
                Ok(Payload {
                    value: header.value.unwrap_or_default(),
                    blobs,
                }),
            ),
            ("err", Some(id), _) => shared.settle(
                id,
                Err(WireError::Service(header.message.unwrap_or_default())),
            ),
            ("event", _, Some(channel)) => {
                shared.listeners.emit(
                    &channel,
                    Payload {
                        value: header.payload.unwrap_or_default(),
                        blobs,
                    },
                );
            }
            // A kind of message from a newer service.
            _ => {}
        }
    }
}

#[cfg(unix)]
mod stream {
    use std::io::{self, Read, Write};
    use std::net::Shutdown;
    use std::os::unix::net::UnixStream;
    use std::path::Path;

    pub struct Stream(UnixStream);

    impl Stream {
        pub fn connect(path: &Path) -> io::Result<Self> {
            UnixStream::connect(path).map(Self)
        }

        pub fn try_clone(&self) -> io::Result<Self> {
            self.0.try_clone().map(Self)
        }

        /// Both directions, for every clone: a read that waits returns.
        pub fn shutdown(&self) {
            let _ = self.0.shutdown(Shutdown::Both);
        }
    }

    impl Read for Stream {
        fn read(&mut self, into: &mut [u8]) -> io::Result<usize> {
            self.0.read(into)
        }
    }

    impl Write for Stream {
        fn write(&mut self, bytes: &[u8]) -> io::Result<usize> {
            self.0.write(bytes)
        }

        fn flush(&mut self) -> io::Result<()> {
            Ok(())
        }
    }
}

/// Not built or run on Windows yet. The pipe is opened for overlapped I/O: a handle that is not does one thing at a
/// time, and a read that waits for the service would hold up every write.
#[cfg(windows)]
mod stream {
    use std::fs::{File, OpenOptions};
    use std::io::{self, Read, Write};
    use std::os::windows::fs::OpenOptionsExt;
    use std::os::windows::io::AsRawHandle;
    use std::path::Path;
    use std::ptr;
    use std::sync::Arc;
    use windows_sys::Win32::Foundation::{
        CloseHandle, ERROR_BROKEN_PIPE, ERROR_IO_PENDING, ERROR_PIPE_NOT_CONNECTED, HANDLE,
    };
    use windows_sys::Win32::Storage::FileSystem::{FILE_FLAG_OVERLAPPED, ReadFile, WriteFile};
    use windows_sys::Win32::System::IO::{CancelIoEx, GetOverlappedResult, OVERLAPPED};
    use windows_sys::Win32::System::Threading::CreateEventW;

    struct Pipe {
        file: File,
        closed: std::sync::atomic::AtomicBool,
    }

    pub struct Stream(Arc<Pipe>);

    /// An event of its own for every read and write, closed with it.
    struct Event(HANDLE);

    impl Drop for Event {
        fn drop(&mut self) {
            // SAFETY: the handle came from CreateEventW and is closed once.
            unsafe { CloseHandle(self.0) };
        }
    }

    impl Stream {
        pub fn connect(path: &Path) -> io::Result<Self> {
            let file = OpenOptions::new()
                .read(true)
                .write(true)
                .custom_flags(FILE_FLAG_OVERLAPPED)
                .open(path)?;
            Ok(Self(Arc::new(Pipe {
                file,
                closed: false.into(),
            })))
        }

        pub fn try_clone(&self) -> io::Result<Self> {
            Ok(Self(self.0.clone()))
        }

        pub fn shutdown(&self) {
            self.0
                .closed
                .store(true, std::sync::atomic::Ordering::SeqCst);
            // SAFETY: the handle is open for as long as the file is; null cancels everything on it.
            unsafe { CancelIoEx(self.0.file.as_raw_handle() as HANDLE, ptr::null()) };
        }

        /// Starts a read or write and waits for it.
        fn run(&self, start: impl FnOnce(HANDLE, *mut OVERLAPPED) -> i32) -> io::Result<usize> {
            let pipe = self.0.file.as_raw_handle() as HANDLE;
            // SAFETY: an unnamed manual-reset event.
            let event = unsafe { CreateEventW(ptr::null(), 1, 0, ptr::null()) };
            if event.is_null() {
                return Err(io::Error::last_os_error());
            }
            let event = Event(event);
            let mut overlapped = OVERLAPPED {
                hEvent: event.0,
                ..Default::default()
            };
            if start(pipe, &mut overlapped) == 0 {
                let error = io::Error::last_os_error();
                if error.raw_os_error() != Some(ERROR_IO_PENDING as i32) {
                    return Err(error);
                }
            }
            // One that started just as the connection closed was not there to be cancelled.
            if self.0.closed.load(std::sync::atomic::Ordering::SeqCst) {
                // SAFETY: as in `shutdown`, for this operation only.
                unsafe { CancelIoEx(pipe, &overlapped) };
            }
            let mut moved = 0;
            // SAFETY: waits until the operation is over, so nothing uses `overlapped` or the buffer after this.
            if unsafe { GetOverlappedResult(pipe, &overlapped, &mut moved, 1) } == 0 {
                return Err(io::Error::last_os_error());
            }
            Ok(moved as usize)
        }
    }

    impl Read for Stream {
        fn read(&mut self, into: &mut [u8]) -> io::Result<usize> {
            let length = u32::try_from(into.len()).unwrap_or(u32::MAX);
            // SAFETY: `into` outlives the read, which `run` waits for.
            let read = self.run(|pipe, overlapped| unsafe {
                ReadFile(
                    pipe,
                    into.as_mut_ptr().cast(),
                    length,
                    ptr::null_mut(),
                    overlapped,
                )
            });
            match read {
                Err(error)
                    if [ERROR_BROKEN_PIPE, ERROR_PIPE_NOT_CONNECTED]
                        .map(|code| Some(code as i32))
                        .contains(&error.raw_os_error()) =>
                {
                    Ok(0)
                }
                read => read,
            }
        }
    }

    impl Write for Stream {
        fn write(&mut self, bytes: &[u8]) -> io::Result<usize> {
            let length = u32::try_from(bytes.len()).unwrap_or(u32::MAX);
            // SAFETY: `bytes` outlives the write, which `run` waits for.
            self.run(|pipe, overlapped| unsafe {
                WriteFile(
                    pipe,
                    bytes.as_ptr().cast(),
                    length,
                    ptr::null_mut(),
                    overlapped,
                )
            })
        }

        fn flush(&mut self) -> io::Result<()> {
            Ok(())
        }
    }
}
