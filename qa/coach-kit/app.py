"""Gets the app's own listening ready to be measured. app.py HUD-FOLDER, then build its tests.
`listens_to_files` in src/speech.rs runs the app's `Ear` on sound files as fast as it can. Two things are added to that check, none to the app:
how long each reading took, and with ZEPHYR_PACE a clock that runs as in a call. A build that has another loop there stops here."""
import pathlib, sys

f = pathlib.Path(sys.argv[1]) / "src/speech.rs"
was, t = "                clock = now + took;\n", f.read_text()
assert t.count(was) == 1, "the build's check has changed: look at app.py"
f.write_text(t.replace(was, was + """                if took > 0.02 {
                    println!("{}", json!({"took": took}));
                }
                if std::env::var_os("ZEPHYR_PACE").is_some() {
                    std::thread::sleep(Duration::from_secs_f32((0.1 - took).max(0.0)));
                }
"""))
