mod common;
use common::*;
fn three() -> World {
    let mut w = open();
    for t in ["first","second","third"] { w.types(t); w.keys("ctrl+s"); }
    w.keys("ctrl+s"); w.go(300);
    w
}
#[test] fn esc() { let mut w = three(); w.keys("escape"); w.go(400); }
#[test] fn del() { let mut w = three(); w.keys("ctrl+backspace"); w.go(400); }
#[test] fn first() { let mut w = three(); w.keys("enter"); w.go(400); }
#[test] fn second() { let mut w = three(); w.keys("down"); w.keys("enter"); w.go(400); }
#[test] fn last() { let mut w = three(); w.keys("up"); w.keys("enter"); w.go(400); }
#[test] fn typed() { let mut w = three(); w.types("x"); w.go(400); }
