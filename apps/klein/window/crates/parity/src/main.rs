//! Holds the window against Electron's pictures and layout.

fn main() -> std::process::ExitCode {
    // `klein-window` does not export its root yet. When it does, this is `klein_parity::main(|stage| klein_window::demo_root(..))`.
    klein_parity::without_a_window()
}
