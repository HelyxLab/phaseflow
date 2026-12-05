<p align="center">
  <img src="site/assets/mark.svg" width="96" alt="Phaseflow Convergence">
</p>

<h1 align="center">HELYX / PHASEFLOW</h1>

<p align="center">
  <em>Observe. Understand. Diagnose.</em>
</p>

Phaseflow is a local-first consensus observatory for Genesis L1. Follow votes as
they reach your browser, replay a recording, or investigate records for earlier
blocks. Phaseflow runs in the browser without an account, wallet or application
backend.

[Phaseflow website](https://phaseflow.helyxlab.workers.dev) ·
[Phaseflow on GitHub](https://github.com/HelyxLab/phaseflow)

![Phaseflow home with entry points for Live, Replay, Historical and Reports](docs/media/01-overview.png)

Start with the Guide's offline walkthrough. The
[Replay validator matrix](docs/media/02-offline-replay.png) shows a paused
practice recording with invented votes.

## Consensus in motion

Explore the validator matrix, Validator Focus and floating Replay controls using an authentic consensus recording.

https://github.com/user-attachments/assets/9f9be229-c94b-4c9c-a96a-756bfa171bb5

## Run locally

With Python 3 installed, run this command from the distribution root:

```sh
python3 tools/serve.py
```

On Windows, use `py -3 tools/serve.py`. Open <http://127.0.0.1:8804/> in a
browser and choose **Guide**. Start with an offline synthetic Replay recording
or the bundled Genesis L1 activity study.

- **Live** connects to the public Genesis L1 endpoint on request. Inspect
  observed voting power, the validator matrix and the local receipt timeline.
- **Replay** opens a local recording offline. Play, seek or step through events
  using the original receipt timing.
- **Historical** explores provider-reported block metadata, linked intervals and
  commit participation. Start with a bundled case, known heights or a UTC time.
- **Reports** turn selected evidence into an Investigation Brief, a Full
  Investigation Report or a Visual Story. Save HTML locally or use the browser
  to print to PDF in Light or Dark. Keep the evidence JSON for exact values.
  When a report uses an imported recording, its evidence ZIP preserves the
  original capture bytes.

## Evidence and limits

Live and Replay describe receipts from one observer. Quorum requires strictly
more than two thirds of eligible voting power for the same block in a phase.
Gaps can leave a conclusion unknown. Historical uses the reported validator set
from the same height to evaluate a reported commit. A linked interval measures
the difference between reported header timestamps. Commitment matches,
independent chain verification and signature verification are distinct checks.

See the [user guide](USER_GUIDE.md) for workflows and evidence interpretation.
See the [changelog](CHANGELOG.md) for the release scope.

## Source and assets

The browser application is in `site/` and runs directly from static files.
Run the complete Node suite with `node --test tests/*.test.mjs`. The suite also
uses Python 3 to check ZIP exports.

Original Phaseflow source code is covered by the [MIT License](LICENSE).
See the [notices](NOTICE.md) for the Convergence identity and bundled data.

## Support Phaseflow

Share Phaseflow with someone who studies consensus or contribute L1 on
Genesis L1 to `helyx.gl1`.

- EVM `0x2700fC08B43736222D2044360E13d1659E4FfA26`
- Cosmos `genesis1yuq0cz95xumzytfqgsmquy73vk0yl73xawj5rk`

Both addresses identify the same Genesis L1 destination.
