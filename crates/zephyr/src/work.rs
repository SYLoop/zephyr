//! `zephyr work`: one prompt in a home of its own, then the process ends (DESIGN §4.28). No
//! channel, no router and no scheduler run beside it, so whoever started it hands the job in on
//! stdin and reads the report on stdout.

use crate::config::Config;
use crate::scheduler::{execute, Spec, Wake};
use crate::store::Store;
use std::future::Future;
use std::sync::Arc;
use tokio::sync::watch;

/// What the child is told before the prompt, as a background task's is (`tasks::BRIEF`).
const BRIEF: &str = "You are doing one job on your own. Nobody reads your messages while you \
work, and nobody can answer a question or approve an action. When you finish, your last message \
is your report: say what you did, what you found, and anything left undone.\n\n";

/// Runs `prompt` as background tasks and jobs run (`scheduler::execute`: the time limit, the
/// stall guard, the budget and the account failover) and gives back its report. `Err` when the
/// run failed, was cut short, or `shutdown` came first, which ends the agent and what it started.
///
/// The gate is not served: with nobody to approve, the plugin refuses what would ask it.
pub async fn run(
    cfg: &Config,
    prompt: &str,
    shutdown: impl Future<Output = ()>,
) -> anyhow::Result<String> {
    anyhow::ensure!(!prompt.trim().is_empty(), "no job on stdin");
    std::fs::create_dir_all(cfg.state_dir())?;
    let mut store = Store::open(&cfg.db_path())?;
    if let Some(why) = store.pause_reason()? {
        anyhow::bail!("paused ({why}): nothing runs in this home until `zephyr resume`");
    }
    let wake = Wake::default();
    let (_keep, cfgs) = watch::channel(Arc::new(cfg.clone()));
    let text = format!("{BRIEF}{prompt}");
    let spec = Spec {
        prompt: &text,
        goal: prompt,
        label: "[zephyr] work".into(),
        session: format!("work-{}", crate::unix_millis()),
        to: ("work".into(), "stdout".into()),
        refuse: "not available in a one-shot job",
        task: None,
        resume: false,
        model: None,
        steers: &wake.steers,
    };
    tokio::select! {
        (status, report, _) = execute(cfg, &mut store, &spec) => {
            anyhow::ensure!(status == "completed", "{report}");
            Ok(report)
        }
        // The agent's only way out, in bridge mode (DESIGN §4.20).
        r = crate::egress::serve(cfgs, &wake) => Err(match r {
            Ok(()) => anyhow::anyhow!("the network proxy ended"),
            Err(e) => e,
        }),
        () = shutdown => anyhow::bail!("stopped before the job was done"),
    }
}
