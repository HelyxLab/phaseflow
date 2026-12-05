# A guide to Phaseflow

Start with the [web guide](https://phaseflow.helyxlab.workers.dev/guide/). It walks through a practice recording, explains the validator matrix and introduces consensus in plain language. The same guide is bundled with the app at `site/guide/` for offline use.

## Choose how to explore

| Mode | What you can do |
| --- | --- |
| [Live](https://phaseflow.helyxlab.workers.dev/#live-controls) | Connect to a public RPC, observe votes and record a session. |
| [Replay](https://phaseflow.helyxlab.workers.dev/#replay-controls) | Open a recording offline, play, pause, change speed, seek or step through the events. |
| [Historical](https://phaseflow.helyxlab.workers.dev/historical/) | Explore recorded cases or investigate stored block and commit records. |

In the validator matrix, the left symbol is the prevote and the right is the precommit. A NIL vote means a vote for no block; a dot means no vote was received in the displayed phase with the available coverage. See the [full symbol legend](https://phaseflow.helyxlab.workers.dev/guide/#patterns).

## Historical investigation

- **Overview:** Genesis L1 public provider only. Up to 20 contiguous heights, or four sampled windows of three heights for wider ranges. Up to two requests per click; use Continue overview for the remaining windows. A sample is not a complete scan.
- **Exact investigation:** up to three adjacent blocks, or up to nine consecutive heights in progressive mode (one height per click, at most three requests).
- **UTC search:** one status read and up to eight header reads per click. A wide search may return a bracket rather than an exact height.
- **Archive:** LiveRaveN direct browser reads were restricted by CORS during validation. Use the bundled archive sample or a compatible local historical RPC file when direct access is unavailable.

Stored commits cannot reconstruct earlier-round votes or vote arrival times. An absent flag does not establish that a validator was offline. See [evidence states](https://phaseflow.helyxlab.workers.dev/guide/#quality) before interpreting a finding.

## Share what you find

Choose the report that suits your reader:

- **Investigation Brief:** the main finding, scope and limits.
- **Full Investigation Report:** findings, methods and a technical appendix with exact evidence.
- **Visual Story:** an illustrated explanation for readers without technical knowledge.

Choose Light or Dark, preview, then Print and Save as PDF. The Full report can omit the appendix from the PDF; its preview and HTML retain it. Follow the [report guide](https://phaseflow.helyxlab.workers.dev/guide/#reports) for A4 settings and Firefox page numbering. Keep evidence JSON alongside the report. Live and Replay also export CSV and an evidence ZIP with the recording and SHA-256 manifest. Imported capture bytes are preserved in that ZIP.

## Offline use and compatibility

Run `python3 tools/serve.py` from the repository root (`py -3 tools/serve.py` on Windows) and open <http://127.0.0.1:8804/guide/>. The bundled practice session is synthetic; the bundled historical studies use attributed public records. Recordings with round proposer context require Phaseflow v1.0.0 or a compatible reader; some earlier v1 readers reject them.

Reading snapshots stay fixed until refreshed. Check the matrix height while validator sets change; refresh simulation validator choices after moving to a new position. If numbered Firefox output cannot fit, the app opens the standard print layout.

The [glossary](https://phaseflow.helyxlab.workers.dev/guide/#glossary) is there whenever a term is unfamiliar.
