//! The microphone for dictation, which was `getUserMedia` and `MediaRecorder`. On Linux it is ALSA, which PipeWire and
//! PulseAudio stand in for, and which is looked up while running. Elsewhere `cpal` knows the way.
//!
//! What the device gives is kept as it comes, and only turned into what the service takes once the recording is over.

use std::cell::RefCell;
use std::rc::Rc;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, PoisonError};

use hayai::{background, post};
use klein_app::{App, DICTATION_RATE, DICTATION_SECONDS, Microphone, Recording};

/// How much of the end the loudness is of, as an `AnalyserNode` looks at it.
const HEARD: usize = 1024;

/// One channel, as loud as the device gave it. The device's thread and the window have it together.
struct Tape {
    rate: u32,
    samples: Mutex<Vec<f32>>,
    /// Nobody wants more of it.
    over: AtomicBool,
}

impl Tape {
    fn new(rate: u32) -> Arc<Tape> {
        Arc::new(Tape { rate, samples: Mutex::default(), over: AtomicBool::new(false) })
    }
    /// Takes frames of so many channels. False once it is over.
    fn take(&self, frames: impl IntoIterator<Item = f32>, channels: usize) -> bool {
        if self.over.load(Ordering::Relaxed) {
            return false;
        }
        let mut samples = self.samples.lock().unwrap_or_else(PoisonError::into_inner);
        // The window ends a recording in time. Should it not get to that, this does not grow for ever.
        if samples.len() < self.rate as usize * (DICTATION_SECONDS + 5) {
            let (mut sum, mut count) = (0.0, 0);
            samples.extend(frames.into_iter().filter_map(|sample| {
                (sum, count) = (sum + sample, count + 1);
                (count == channels).then(|| (std::mem::take(&mut sum) / std::mem::take(&mut count) as f32).clamp(-1.0, 1.0))
            }));
        }
        true
    }
    /// The device went away. What was said until then is kept, as when a track of a `MediaStream` ends.
    fn cut(self: &Arc<Tape>) {
        let tape = self.clone();
        post(move || {
            if !tape.over.load(Ordering::Relaxed) && let Some(app) = ENDS.with_borrow(|app| *app) {
                app.finish_dictation();
            }
        });
    }
}

thread_local!(static ENDS: RefCell<Option<App>> = const { RefCell::new(None) });

struct Taping {
    tape: Arc<Tape>,
    /// It records for as long as this is there.
    _device: imp::Open,
}

impl Drop for Taping {
    fn drop(&mut self) {
        self.tape.over.store(true, Ordering::Relaxed);
    }
}

impl Recording for Taping {
    fn finish(self: Box<Self>) -> Result<Vec<f32>, String> {
        self.tape.over.store(true, Ordering::Relaxed);
        let samples = std::mem::take(&mut *self.tape.samples.lock().unwrap_or_else(PoisonError::into_inner));
        if samples.is_empty() { Err("Nothing came from the microphone.".into()) } else { Ok(at_rate(&samples, self.tape.rate, DICTATION_RATE as u32)) }
    }
    fn level(&self) -> f32 {
        let samples = self.tape.samples.lock().unwrap_or_else(PoisonError::into_inner);
        level(&samples[samples.len().saturating_sub(HEARD)..])
    }
}

/// `animate` in `dictation-glyph.tsx`, before its spring.
fn level(samples: &[f32]) -> f32 {
    let power: f32 = samples.iter().map(|sample| sample * sample).sum();
    let rms = (power / HEARD as f32).sqrt();
    ((rms - 0.005).max(0.0) * 10.0).sqrt().min(1.0)
}

/// The same sound in another number of samples a second. What the new one has no room for is taken out first, or it would
/// come back as other tones.
fn at_rate(samples: &[f32], from: u32, to: u32) -> Vec<f32> {
    if from == to || from == 0 || samples.is_empty() {
        return samples.to_vec();
    }
    /// Zero crossings of the sinc to either side.
    const WIDE: f64 = 16.0;
    let shared = {
        let (mut a, mut b) = (from, to);
        while b > 0 {
            (a, b) = (b, a % b);
        }
        a
    };
    let (from, to) = ((from / shared) as usize, (to / shared) as usize);
    // A little below the half of the lower rate, where the filter's slope ends.
    let cut = (to as f64 / from as f64).min(1.0) * 0.94;
    let half = WIDE / cut;
    let reach = half.ceil() as usize;
    // A new sample falls on one of `to` places between two old ones, and each has its own weights.
    let weights: Vec<Vec<f32>> = (0..to).map(|place| {
        let all: Vec<f64> = (0..=2 * reach).map(|i| {
            let x = i as f64 - reach as f64 - place as f64 / to as f64;
            if x.abs() >= half {
                return 0.0;
            }
            let angle = std::f64::consts::PI * x * cut;
            let sinc = if angle.abs() < 1e-9 { 1.0 } else { angle.sin() / angle };
            sinc * (std::f64::consts::FRAC_PI_2 * x / half).cos().powi(2)
        }).collect();
        let sum: f64 = all.iter().sum();
        all.into_iter().map(|weight| (weight / sum) as f32).collect()
    }).collect();
    (0..(samples.len() * to).div_ceil(from)).map(|n| {
        let (near, place) = (n * from / to, n * from % to);
        // Before the first sample and after the last it is silent.
        let first = near.saturating_sub(reach);
        let skipped = first + reach - near;
        samples[first..].iter().zip(&weights[place][skipped..]).map(|(sample, weight)| sample * weight).sum()
    }).collect()
}

struct Device;

impl Microphone for Device {
    fn open(&self, opened: Box<dyn FnOnce(Result<Box<dyn Recording>, String>)>) {
        imp::open(move |found| opened(found.map(|(tape, device)| Box::new(Taping { tape, _device: device }) as Box<dyn Recording>)));
    }
}

/// Dictation records with the computer's microphone from now on.
pub fn connect(app: App) {
    ENDS.set(Some(app));
    app.set_microphone(Rc::new(Device));
}

#[cfg(target_os = "linux")]
mod imp {
    use std::ffi::{CStr, c_char, c_int, c_long, c_uint, c_ulong, c_void};

    use super::{Arc, Ordering, Tape, background};

    type Pcm = *mut c_void;
    /// What is needed of libasound.
    #[derive(Clone, Copy)]
    struct Alsa {
        open: unsafe extern "C" fn(*mut Pcm, *const c_char, c_int, c_int) -> c_int,
        set_params: unsafe extern "C" fn(Pcm, c_int, c_int, c_uint, c_uint, c_int, c_uint) -> c_int,
        read: unsafe extern "C" fn(Pcm, *mut c_void, c_ulong) -> c_long,
        recover: unsafe extern "C" fn(Pcm, c_int, c_int) -> c_int,
        close: unsafe extern "C" fn(Pcm) -> c_int,
        says: unsafe extern "C" fn(c_int) -> *const c_char,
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
            // SAFETY: the signatures are those of alsa/pcm.h and alsa/error.h, which have not changed in this version.
            unsafe {
                let lib = libc::dlopen(c"libasound.so.2".as_ptr(), libc::RTLD_NOW | libc::RTLD_LOCAL);
                if lib.is_null() {
                    return None;
                }
                Some(Alsa {
                    open: named(lib, c"snd_pcm_open")?,
                    set_params: named(lib, c"snd_pcm_set_params")?,
                    read: named(lib, c"snd_pcm_readi")?,
                    recover: named(lib, c"snd_pcm_recover")?,
                    close: named(lib, c"snd_pcm_close")?,
                    says: named(lib, c"snd_strerror")?,
                })
            }
        }
        fn good(self, code: c_int) -> Result<(), String> {
            if code >= 0 {
                return Ok(());
            }
            // SAFETY: it gives a text that stays for every number.
            Err(unsafe { CStr::from_ptr((self.says)(code)) }.to_string_lossy().into_owned())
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
    /// Capture, samples as floats of this machine, one channel.
    const CAPTURE: c_int = 1;
    const FLOAT: c_int = if cfg!(target_endian = "big") { 15 } else { 14 };
    const IN_TURNS: c_int = 3;

    /// The thread has the device, and sees on the tape when it is over.
    pub type Open = ();

    /// A desktop that shares the microphone may take its time to answer.
    pub fn open(done: impl FnOnce(Result<(Arc<Tape>, Open), String>) + 'static) {
        background(|| start("default"), move |tape| done(tape.map(|tape| (tape, ()))));
    }

    pub(super) fn start(name: &str) -> Result<Arc<Tape>, String> {
        let alsa = Alsa::find().ok_or("There is no libasound.so.2.")?;
        let name = std::ffi::CString::new(name).map_err(|why| why.to_string())?;
        let mut pcm = std::ptr::null_mut();
        // SAFETY: the pointer is filled in when it returns 0, and only used then.
        let device = unsafe {
            alsa.good((alsa.open)(&mut pcm, name.as_ptr(), CAPTURE, 0))?;
            Device(alsa, pcm)
        };
        // SAFETY: the device is open.
        alsa.good(unsafe { (alsa.set_params)(pcm, FLOAT, IN_TURNS, 1, RATE, 1, 100_000) })?;
        let tape = Tape::new(RATE);
        let to = tape.clone();
        let record = move || {
            let device = device;
            let mut samples = vec![0f32; FRAMES];
            while !to.over.load(Ordering::Relaxed) {
                // SAFETY: there is room for as many frames.
                let read = unsafe { (device.0.read)(device.1, samples.as_mut_ptr().cast(), FRAMES as c_ulong) };
                if read >= 0 {
                    to.take(samples[..read as usize].iter().copied(), 1);
                    // SAFETY: the device is open. It may have run over, or slept.
                } else if unsafe { (device.0.recover)(device.1, read as c_int, 1) } < 0 {
                    return to.cut();
                }
            }
        };
        std::thread::Builder::new().name("dictation".into()).spawn(record).map_err(|why| why.to_string())?;
        Ok(tape)
    }
}

#[cfg(not(target_os = "linux"))]
mod imp {
    use cpal::traits::{DeviceTrait, HostTrait, StreamTrait};
    use cpal::{FromSample, Sample, SampleFormat, SizedSample};

    use super::{Arc, Tape};

    pub type Open = cpal::Stream;

    pub fn open(done: impl FnOnce(Result<(Arc<Tape>, Open), String>) + 'static) {
        allowed(move |yes| done(if yes { start() } else { Err("The microphone is not allowed.".into()) }));
    }

    fn start() -> Result<(Arc<Tape>, Open), String> {
        let device = cpal::default_host().default_input_device().ok_or("There is no microphone.")?;
        let config = device.default_input_config().map_err(|why| why.to_string())?;
        let tape = Tape::new(config.sample_rate());
        let stream = match config.sample_format() {
            SampleFormat::F32 => stream::<f32>(&device, &config, &tape),
            SampleFormat::I16 => stream::<i16>(&device, &config, &tape),
            SampleFormat::I32 => stream::<i32>(&device, &config, &tape),
            SampleFormat::U8 => stream::<u8>(&device, &config, &tape),
            other => Err(format!("The microphone speaks {other}.")),
        }?;
        stream.play().map_err(|why| why.to_string())?;
        Ok((tape, stream))
    }

    fn stream<T: SizedSample>(device: &cpal::Device, config: &cpal::SupportedStreamConfig, tape: &Arc<Tape>) -> Result<Open, String>
    where
        f32: FromSample<T>,
    {
        let (channels, to, lost) = (usize::from(config.channels()).max(1), tape.clone(), tape.clone());
        let hear = move |data: &[T], _: &_| _ = to.take(data.iter().map(|sample| f32::from_sample(*sample)), channels);
        // It also tells of a few samples that were missed, which is no reason to stop.
        let fail = move |why: cpal::Error| if matches!(why.kind(), cpal::ErrorKind::DeviceNotAvailable | cpal::ErrorKind::StreamInvalidated) { lost.cut() };
        device.build_input_stream(config.config(), hear, fail, None).map_err(|why| why.to_string())
    }

    /// Windows refuses to open a microphone it does not allow.
    #[cfg(not(target_os = "macos"))]
    fn allowed(then: impl FnOnce(bool) + 'static) {
        then(true);
    }

    /// macOS would record silence, so it is asked first, and asks the user the first time.
    #[cfg(target_os = "macos")]
    fn allowed(then: impl FnOnce(bool) + 'static) {
        use block2::RcBlock;
        use objc2::{class, msg_send, runtime::{AnyObject, Bool}};
        use std::{cell::RefCell, sync::Mutex};

        #[link(name = "AVFoundation", kind = "framework")]
        unsafe extern "C" {
            static AVMediaTypeAudio: *mut AnyObject;
        }
        type Then = Box<dyn FnOnce(bool)>;
        thread_local!(static WAITS: RefCell<Option<Then>> = const { RefCell::new(None) });

        // Only the last dictation still waits for an answer.
        WAITS.set(Some(Box::new(then)));
        let (answer, heard) = std::sync::mpsc::channel::<bool>();
        let answer = Mutex::new(answer);
        let tell = RcBlock::new(move |yes: Bool| if let Ok(answer) = answer.lock() { _ = answer.send(yes.as_bool()) });
        // SAFETY: both are as AVCaptureDevice.h declares them. The block is called once, from a thread of the system's.
        unsafe {
            let _: () = msg_send![class!(AVCaptureDevice), requestAccessForMediaType: AVMediaTypeAudio, completionHandler: &*tell];
        }
        super::background(move || heard.recv().unwrap_or(false), |yes| if let Some(then) = WAITS.take() { then(yes) });
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn tone(hertz: f32, rate: u32, seconds: f32) -> Vec<f32> {
        (0..(rate as f32 * seconds) as usize).map(|i| (std::f32::consts::TAU * hertz * i as f32 / rate as f32).sin() * 0.5).collect()
    }
    fn loud(samples: &[f32]) -> f32 {
        (samples.iter().map(|sample| sample * sample).sum::<f32>() / samples.len() as f32).sqrt()
    }

    #[test]
    fn a_tone_stays_what_it_was_at_the_rate_of_the_service() {
        for rate in [44_100, 48_000, 96_000, 8_000] {
            let got = at_rate(&tone(440.0, rate, 0.5), rate, 16_000);
            assert!((got.len() as i64 - 8_000).abs() <= 1, "{rate}: {}", got.len());
            let want = tone(440.0, 16_000, 0.5);
            // Not at the ends, where half of what is needed is missing.
            let apart = got[200..7_800].iter().zip(&want[200..]).map(|(a, b)| (a - b).abs()).fold(0.0, f32::max);
            assert!(apart < 0.01, "{rate}: {apart}");
        }
    }

    #[test]
    fn what_the_lower_rate_cannot_hold_is_gone() {
        assert!(loud(&at_rate(&tone(11_000.0, 48_000, 0.5), 48_000, 16_000)[200..7_800]) < 0.003);
    }

    #[test]
    fn channels_become_one() {
        let tape = Tape::new(16_000);
        assert!(tape.take([0.2, 0.4, -1.0, 0.0, 3.0, 3.0], 2));
        assert_eq!(*tape.samples.lock().unwrap(), [0.3, -0.5, 1.0]);
        tape.over.store(true, Ordering::Relaxed);
        assert!(!tape.take([0.1, 0.1], 2));
        assert_eq!(tape.samples.lock().unwrap().len(), 3);
    }

    #[test]
    fn the_loudness_is_that_of_the_page() {
        assert_eq!(level(&[0.0; HEARD]), 0.0);
        assert_eq!(level(&[0.004; HEARD]), 0.0);
        assert!((level(&[0.045; HEARD]) - 0.4_f32.sqrt()).abs() < 1e-3);
        assert_eq!(level(&[0.9; HEARD]), 1.0);
    }

    /// ALSA's own `null` device gives silence, so the library, its functions and the thread are tried without a microphone.
    #[test]
    #[cfg(target_os = "linux")]
    fn records_from_a_device_and_says_when_there_is_none() {
        let why = imp::start("klein-has-no-such-device").err();
        assert!(why.is_some());
        match imp::start("null") {
            Ok(tape) => {
                let until = std::time::Instant::now() + std::time::Duration::from_secs(5);
                while tape.samples.lock().unwrap().len() < 4_800 && std::time::Instant::now() < until {
                    std::thread::sleep(std::time::Duration::from_millis(5));
                }
                let recording = Box::new(Taping { tape, _device: () });
                assert_eq!(recording.level(), 0.0);
                assert!(recording.finish().unwrap().len() >= 1_600);
            }
            // Nothing to try it with on a computer without ALSA or its settings.
            Err(why) => println!("no null device: {why}"),
        }
    }
}
