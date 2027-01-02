//! Somewhere to play the sound of the opening. On Linux that is ALSA, which PipeWire and PulseAudio stand in for, and
//! which is looked up while running: a computer without it opens Klein in silence. Elsewhere `cpal` knows the way.

/// Samples of both sides in turns, for as long as it is there.
pub struct Speaker(#[allow(dead_code)] imp::Open);

impl Speaker {
    /// Plays what is made for a device that takes so many samples a second. Nothing when there is none.
    pub fn open<F: FnMut(&mut [f32]) + Send + 'static>(make: impl FnOnce(f64) -> F) -> Option<Speaker> {
        imp::open(make).map(Speaker)
    }
}

#[cfg(target_os = "linux")]
mod imp {
    use std::ffi::{CStr, c_char, c_int, c_long, c_uint, c_ulong, c_void};
    use std::sync::{Arc, atomic::{AtomicBool, Ordering}};

    type Pcm = *mut c_void;
    /// What is needed of libasound.
    #[derive(Clone, Copy)]
    struct Alsa {
        open: unsafe extern "C" fn(*mut Pcm, *const c_char, c_int, c_int) -> c_int,
        set_params: unsafe extern "C" fn(Pcm, c_int, c_int, c_uint, c_uint, c_int, c_uint) -> c_int,
        write: unsafe extern "C" fn(Pcm, *const c_void, c_ulong) -> c_long,
        recover: unsafe extern "C" fn(Pcm, c_int, c_int) -> c_int,
        close: unsafe extern "C" fn(Pcm) -> c_int,
    }
    impl Alsa {
        fn find() -> Option<Alsa> {
            /// # Safety
            /// `F` is the type of the function called that.
            unsafe fn named<F: Copy>(lib: *mut c_void, name: &CStr) -> Option<F> {
                const { assert!(size_of::<F>() == size_of::<*mut c_void>()) };
                // SAFETY: the library stays open, and a function pointer is as large as any other.
                unsafe {
                    let at = libc::dlsym(lib, name.as_ptr());
                    (!at.is_null()).then(|| std::mem::transmute_copy(&at))
                }
            }
            // SAFETY: the signatures are those of alsa/pcm.h, which have not changed in this version of the library.
            unsafe {
                let lib = libc::dlopen(c"libasound.so.2".as_ptr(), libc::RTLD_NOW | libc::RTLD_LOCAL);
                if lib.is_null() {
                    return None;
                }
                Some(Alsa {
                    open: named(lib, c"snd_pcm_open")?,
                    set_params: named(lib, c"snd_pcm_set_params")?,
                    write: named(lib, c"snd_pcm_writei")?,
                    recover: named(lib, c"snd_pcm_recover")?,
                    close: named(lib, c"snd_pcm_close")?,
                })
            }
        }
    }
    struct Device(Alsa, Pcm);
    // SAFETY: only one thread has it at a time, which is all ALSA asks for.
    unsafe impl Send for Device {}
    impl Drop for Device {
        fn drop(&mut self) {
            // SAFETY: it was opened and not closed yet.
            unsafe { (self.0.close)(self.1) };
        }
    }

    const RATE: u32 = 48000;
    const FRAMES: usize = 480;
    /// Playback, samples as floats of this machine, left and right in turns.
    const PLAY: c_int = 0;
    const FLOAT: c_int = if cfg!(target_endian = "big") { 15 } else { 14 };
    const IN_TURNS: c_int = 3;

    pub struct Open(Arc<AtomicBool>);
    impl Drop for Open {
        fn drop(&mut self) {
            self.0.store(true, Ordering::Relaxed);
        }
    }

    pub fn open<F: FnMut(&mut [f32]) + Send + 'static>(make: impl FnOnce(f64) -> F) -> Option<Open> {
        let alsa = Alsa::find()?;
        let mut pcm = std::ptr::null_mut();
        // SAFETY: the pointer is filled in when it returns 0, and only used then.
        let device = unsafe {
            if (alsa.open)(&mut pcm, c"default".as_ptr(), PLAY, 0) != 0 {
                return None;
            }
            Device(alsa, pcm)
        };
        // SAFETY: the device is open.
        if unsafe { (alsa.set_params)(pcm, FLOAT, IN_TURNS, 2, RATE, 1, 50_000) } != 0 {
            return None;
        }
        let over = Arc::new(AtomicBool::new(false));
        let (mut fill, ends) = (make(f64::from(RATE)), over.clone());
        let play = move || {
            let device = device;
            let mut samples = vec![0f32; FRAMES * 2];
            while !ends.load(Ordering::Relaxed) {
                fill(&mut samples);
                let mut at = 0;
                while at < FRAMES {
                    // SAFETY: as many frames as there are left in the buffer.
                    let wrote = unsafe { (device.0.write)(device.1, samples[at * 2..].as_ptr().cast(), (FRAMES - at) as c_ulong) };
                    if wrote >= 0 {
                        at += wrote as usize;
                        // SAFETY: the device is open. It may have run dry, or slept.
                    } else if unsafe { (device.0.recover)(device.1, wrote as c_int, 1) } < 0 {
                        return;
                    }
                }
            }
        };
        std::thread::Builder::new().name("pigment sound".into()).spawn(play).ok()?;
        Some(Open(over))
    }
}

#[cfg(not(target_os = "linux"))]
mod imp {
    use cpal::traits::{DeviceTrait, HostTrait, StreamTrait};

    pub type Open = cpal::Stream;

    pub fn open<F: FnMut(&mut [f32]) + Send + 'static>(make: impl FnOnce(f64) -> F) -> Option<Open> {
        let device = cpal::default_host().default_output_device()?;
        let config = device.default_output_config().ok()?;
        let channels = usize::from(config.channels());
        if config.sample_format() != cpal::SampleFormat::F32 || channels == 0 {
            return None;
        }
        let mut fill = make(f64::from(config.sample_rate()));
        let mut both = vec![];
        let play = move |to: &mut [f32], _: &_| {
            both.resize(to.len() / channels * 2, 0.0);
            fill(&mut both);
            for (to, from) in to.chunks_mut(channels).zip(both.chunks(2)) {
                match to {
                    [one] => *one = (from[0] + from[1]) / 2.0,
                    [l, r, rest @ ..] => {
                        (*l, *r) = (from[0], from[1]);
                        rest.fill(0.0);
                    }
                    [] => {}
                }
            }
        };
        let stream = device.build_output_stream(config.config(), play, |_| {}, None).ok()?;
        stream.play().ok()?;
        Some(stream)
    }
}
