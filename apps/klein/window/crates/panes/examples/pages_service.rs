//! The panes with pages that the real service draws: `test/ui/native-panes.sh` has Electron start this where klein-window
//! would be. A web page, a PDF, an HTML file and the video of a remote screen, each looked at as it comes out of the
//! window, with pointer, wheel and keys on their way back. Pictures of each go to the folder in `KLEIN_TEST_STATE`.

use std::cell::{Cell, RefCell};
use std::io::{Read, Write};
use std::path::PathBuf;
use std::rc::Rc;
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::{Duration, Instant};

use hayai::testing::TestApp;
use hayai::*;
use klein_app::{App, Keep, SurfaceKind};
use klein_model::panel_surfaces::PanelAction;
use klein_panes::surface;
use klein_web::Page;
use klein_wire::{Klein, SocketBridge};
use serde_json::{Value, json};

const STEP: Duration = Duration::from_secs(15);
const SIZE: (f32, f32) = (720.0, 640.0);

const WEB: &str = "<!doctype html><title>Start</title><style>body{margin:0;background:#00c060;height:3000px}input{position:absolute;left:40px;top:100px;width:200px;height:30px}</style>
<button style='position:absolute;left:40px;top:40px;width:120px;height:40px' onclick='document.title=\"Pressed\";document.body.style.background=\"#c02040\"'>Press</button>
<input oninput='document.title=this.value'><script>addEventListener('scroll',()=>{document.title='Scrolled '+Math.round(scrollY)})</script>";
/// Draws a red and a blue frame and says what they are as H.264.
const FILM: &str = "<canvas width=320 height=180></canvas><script>
const say=(state)=>postMessage({kleinViz:1,type:'state',state},'*');
(async()=>{try{
const canvas=document.querySelector('canvas'),to=canvas.getContext('2d'),chunks=[];
const config={codec:'avc1.42001f',width:320,height:180,avc:{format:'annexb'},bitrate:500000,latencyMode:'realtime'};
if(!(await VideoEncoder.isConfigSupported(config)).supported)return say({none:true});
const encoder=new VideoEncoder({output:(chunk)=>{const data=new Uint8Array(chunk.byteLength);chunk.copyTo(data);chunks.push({key:chunk.type==='key',data:btoa(String.fromCharCode(...data))})},error:(error)=>say({error:String(error)})});
encoder.configure(config);
for(const [at,ink] of ['#f00000','#0000f0'].entries()){to.fillStyle=ink;to.fillRect(0,0,320,180);const frame=new VideoFrame(canvas,{timestamp:at*40000});encoder.encode(frame,{keyFrame:at===0});frame.close()}
await encoder.flush();say({chunks})}catch(error){say({error:String(error)})}})();
</script>";

struct Window {
    app: App,
    test: TestApp,
    closed: Arc<AtomicBool>,
    show: Signal<u32>,
    what: Rc<RefCell<Option<Rc<dyn Fn() -> El>>>>,
    out: PathBuf,
}

impl Window {
    fn turn(&mut self) {
        std::thread::sleep(Duration::from_millis(4));
        self.test.advance_ms(4);
    }
    fn until<T>(&mut self, what: &str, mut there: impl FnMut(&mut Window) -> Option<T>) -> T {
        let end = Instant::now() + STEP;
        loop {
            if let Some(found) = there(self) {
                return found;
            }
            assert!(!self.closed.load(Ordering::SeqCst), "the service hung up before {what}");
            if Instant::now() > end {
                self.keep("failed");
                let texts: Vec<String> = self.test.elements().into_iter().flat_map(|el| [Some(el.name), el.text]).flatten().filter(|text| !text.is_empty()).collect();
                panic!("no {what}. There is {texts:?}");
            }
            self.turn();
        }
    }
    fn show(&mut self, build: impl Fn() -> El + 'static) {
        *self.what.borrow_mut() = Some(Rc::new(build));
        self.show.update(|show| *show += 1);
        self.turn();
    }
    fn keep(&mut self, name: &str) {
        let picture = self.test.picture();
        _ = picture.save(self.out.join(format!("{name}.png")));
    }
    /// The colour of the window there.
    fn ink(&mut self, x: f32, y: f32) -> [u8; 4] {
        let picture = self.test.picture();
        picture.pixel((x * 2.0) as u32, (y * 2.0) as u32)
    }
    fn near(&mut self, x: f32, y: f32, want: [u8; 3]) -> Option<()> {
        let got = self.ink(x, y);
        (0..3).all(|part| got[part].abs_diff(want[part]) < 24).then_some(())
    }
}

/// A server of one page.
fn serve() -> String {
    let server = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
    let at = format!("http://127.0.0.1:{}/", server.local_addr().unwrap().port());
    std::thread::spawn(move || {
        for stream in server.incoming().flatten() {
            let mut stream = stream;
            _ = stream.read(&mut [0; 4096]);
            _ = write!(stream, "HTTP/1.1 200 OK\r\nContent-Type: text/html\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{WEB}", WEB.len());
        }
    });
    at
}

fn web(window: &mut Window) {
    let app = window.app;
    app.panel_action(&PanelAction::OpenBrowser { url: Some(serve()), reuse: false }, None);
    let id = app.active_panel.peek().surfaces.last().unwrap().id().to_owned();
    let own = id.clone();
    window.show(move || surface(app, &own));
    window.until("picture of the web page", |window| window.near(400.0, 400.0, [0, 0xc0, 0x60]));
    window.keep("web");
    let page = |window: &mut Window, name: &str| {
        let name = name.to_owned();
        window.until(&format!("page called {name}"), move |window| window.test.find_role(Role::Group, &name))
    };
    let at = page(window, "Start").bounds();
    window.test.click_at(at.x + 100.0, at.y + 60.0);
    page(window, "Pressed");
    window.until("repainted page", |window| window.near(400.0, 400.0, [0xc0, 0x20, 0x40]));
    window.test.click_at(at.x + 100.0, at.y + 115.0);
    window.turn();
    window.test.type_text("hi");
    page(window, "hi");
    window.test.input(Input::Ime(Ime::Commit("\u{4f60}".to_owned())));
    page(window, "hi\u{4f60}");
    window.keep("web-typed");
    window.test.move_to(at.x + 300.0, at.y + 300.0);
    window.test.wheel(0.0, 200.0);
    window.until("scrolled page", |window| window.test.elements().into_iter().find(|el| el.name.starts_with("Scrolled ")));
    window.test.resize(600.0, 500.0, 2.0);
    window.until("page of another size", |window| window.near(590.0, 490.0, [0xc0, 0x20, 0x40]));
    window.test.resize(SIZE.0, SIZE.1, 2.0);
    println!("A web page: ok");
}

fn paper(window: &mut Window) {
    let app = window.app;
    window.show(move || surface(app, "document"));
    app.show_document("paper.pdf", None);
    window.until("page of the PDF", |window| window.test.find("Page 1"));
    // Something is printed on it.
    window.until("print on the page", |window| {
        let picture = window.test.picture();
        let dark = (120..600).step_by(2).flat_map(|x| (160..600).step_by(2).map(move |y| (x, y))).filter(|(x, y)| picture.pixel(x * 2, y * 2)[..3].iter().all(|part| *part < 90)).count();
        (dark > 40 && window.test.find("Opening paper.pdf\u{2026}").is_none()).then_some(())
    });
    for _ in 0..50 {
        window.turn();
    }
    window.keep("paper");
    println!("A PDF: ok");
}

fn film(window: &mut Window) {
    let app = window.app;
    let (chunks, heard) = (Rc::new(RefCell::new(None::<Value>)), Rc::new(RefCell::new(Vec::<Value>::new())));
    let to = chunks.clone();
    window.show(move || {
        let (page, to) = (Page::new(app, "film", SurfaceKind::Html(FILM.to_owned())), to.clone());
        page.on_message(move |said| if said["type"] == "state" { *to.borrow_mut() = Some(said["state"].clone()) });
        page.view("Film".to_owned(), true, || false).grow()
    });
    let made = window.until("frames", |_| chunks.borrow().clone());
    if made["none"] == true {
        return println!("The video of a remote screen: not tried, this Electron has no encoder");
    }
    let chunks = made["chunks"].as_array().unwrap_or_else(|| panic!("no frames: {made}")).clone();
    let slot = Rc::new(RefCell::new(None::<Page>));
    let (own, said) = (slot.clone(), heard.clone());
    window.show(move || {
        let (page, said) = (Page::new(app, "screen", SurfaceKind::Screen), said.clone());
        page.on_message(move |message| said.borrow_mut().push(message.clone()));
        *own.borrow_mut() = Some(page.clone());
        page.picture(true).grow()
    });
    let has = |kind: &str, count: usize| {
        let (heard, kind) = (heard.clone(), kind.to_owned());
        move |_: &mut Window| (heard.borrow().iter().filter(|said| said["type"] == kind.as_str()).count() >= count).then_some(())
    };
    window.until("page with a decoder", has("ready", 1));
    let page = slot.borrow().clone().unwrap();
    let send = |at: usize| page.message(json!({ "type": "frame", "session": "a", "seq": at, "keyframe": chunks[at]["key"], "codec": "avc1.42001f", "data": chunks[at]["data"] }));
    send(0);
    window.until("first frame", has("drawn", 1));
    window.until("red picture", |window| window.near(300.0, 300.0, [0xf0, 0, 0]));
    send(1);
    window.until("second frame", has("drawn", 2));
    window.until("blue picture", |window| window.near(300.0, 300.0, [0, 0, 0xf0]));
    assert!(heard.borrow().iter().any(|said| said["type"] == "size" && said["width"] == 320 && said["height"] == 180));
    page.message(json!({ "type": "frame", "session": "b", "seq": 9, "keyframe": true, "codec": "avc1.42001f", "data": "AAAA" }));
    window.until("word of a broken frame", has("lost", 1));
    println!("The video of a remote screen: ok");
}

fn main() {
    let state = PathBuf::from(std::env::var_os("KLEIN_TEST_STATE").expect("KLEIN_TEST_STATE"));
    let failed = state.join("failed");
    let before = std::panic::take_hook();
    std::panic::set_hook(Box::new(move |info| {
        if !failed.exists() {
            _ = std::fs::write(&failed, info.to_string());
        }
        before(info);
        std::process::exit(1);
    }));
    let bridge = Arc::new(SocketBridge::from_environment().expect("the service is there"));
    let closed = Arc::new(AtomicBool::new(false));
    let hung_up = closed.clone();
    bridge.on_closed(move || hung_up.store(true, Ordering::SeqCst));
    let klein = Klein::over(bridge);
    klein.window_options().wait().expect("how to open");

    let (slot, of_app) = (Rc::new(Cell::new(None)), klein.clone());
    let what: Rc<RefCell<Option<Rc<dyn Fn() -> El>>>> = Rc::default();
    let (to, from) = (slot.clone(), what.clone());
    let options = WindowOptions { width: SIZE.0 as u32, height: SIZE.1 as u32, ..WindowOptions::default() };
    let test = TestApp::with(options, 2.0, move || {
        klein_look::install();
        let (app, show) = (App::new(of_app, Keep::in_memory()), signal(0));
        to.set(Some((app, show)));
        let from = from.clone();
        col().fill().bg(|| klein_look::tokens().background).child(klein_look::watch_scale()).child(col().grow().swap(show, move |_: u32| {
            let build = from.borrow().clone();
            build.map_or_else(col, |build| build()).grow()
        }))
    });
    let (app, show) = slot.get().unwrap();
    let mut window = Window { app, test, closed, show, what, out: state.clone() };
    app.start();
    window.until("workspace", |window| {
        assert_eq!(window.app.boot_error.peek(), None);
        window.app.booted.peek().then_some(())
    });
    web(&mut window);
    paper(&mut window);
    film(&mut window);
    std::fs::write(state.join("done"), "").unwrap();
    klein.window_close();
    let end = Instant::now() + STEP;
    while !window.closed.load(Ordering::SeqCst) && Instant::now() < end {
        window.turn();
    }
}
