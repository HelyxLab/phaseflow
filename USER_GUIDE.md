# Phaseflow user guide

Start the local server with `python3 tools/serve.py` (`py -3 tools/serve.py`
on Windows) and open <http://127.0.0.1:8804/>. The **Guide** in the header
includes an offline walkthrough, a vote legend and a glossary.

## Read your first votes offline

1. Open **Practice Replay with an offline sample** and choose **Open synthetic
   recording**. It contains invented votes and opens without a public connection.
2. Step or play, then inspect the **Validator matrix**. The left symbol is the
   prevote, and the right symbol is the precommit. Select a validator to see both
   votes and the full consensus address. Expand **Full BlockIDs and operator
   metadata** to inspect exact identifiers.
3. Try **Next event** in the floating player. The dock shares a position with
   the inline player. On a small screen, choose **Expand** for more controls.
4. For a practice capture, choose **Go Live**, then **Arm recording** and
   **Load practice**. The 68 units of invented prevote power clear the required
   67. The precommits stay below quorum. Choose **Review capture** or
   **Save recording**.

Quorum requires strictly more than two thirds of eligible voting power for
one block in a phase. The matrix distinguishes a received NIL vote, which is a
vote for no block, from a vote the observer did not receive. In **Validator
Focus**, a validator name helps recognition and the consensus address identifies
the evidence. Use **Return to validator** to return to the tile or filter.

## Follow a recorded Historical case

Choose **Historical**, then **Open Genesis L1 activity study**. Open **Compact
metadata for both study windows**, and follow the links to the timeline or
heatmap. A header can support an interval when it links to its parent. The
heatmap needs a matched commit and validator set from the same height.

| Heatmap | Meaning |
| --- | --- |
| B | The reported precommit signed the block |
| N | The reported precommit voted NIL |
| A | The reported commit has an absent flag |
| ? | Evidence unavailable |
| – | The validator is outside the matched set at that height |

A linked interval belongs to the later block. It needs adjacent headers with
matching complete parent identifiers and measures the difference between
their reported timestamps. Transaction counts include all transaction types.
An absent flag describes the reported commit entry. Validator uptime and
earlier-round votes remain unknown from that entry.

## Investigate your own question

**Live and Replay.** Choose **Connect** to observe the public source, or
**Record Live** to connect and capture. Choose **Review capture** to replay a
fixed copy, including while recording continues. **Go Live** returns to the
current app state without opening a new connection. The timeline uses local
receipt time. Look for gaps or changes of source before comparing timings.

Recordings with round proposer context use the v1 Replay format and require
Phaseflow v1.0.0 or another reader that supports that context. Some earlier v1
readers reject those recordings.

**Historical.** Start from known heights, **Read overview**, or **Find a block
by UTC time**. The overview returns compact header metadata, and a time search
can return a bracket. Use **Read public records** to check up to three adjacent
blocks, or use **Progressive exact investigation** to check up to nine consecutive
heights one per click. If the provider restricts browser access, use the bundled
archive sample or open a compatible local historical RPC file. Compare windows
using their matched and measured counts. A matched commit uses the reported
validator set from that height. A validator commitment match means the
calculated digest agrees with a reported header. Independent chain trust and
signature verification require separate evidence. Inconsistent or unavailable
records limit what the comparison can support.

Panels marked **Reading snapshot** hold their values while open. Refresh to
read newer evidence. The validator matrix can retain the previous set while it
waits for the next one. Check its displayed height when inspecting power. If
you run a local simulation, refresh its validator choices after changing position.
The simulation calculates a hypothetical quorum result.

## Choose a report

- **Investigation Brief** gives the main observation, scope and limits in about
  one minute.
- **Full Investigation Report** explains the findings, their interpretation,
  supporting evidence and methodology. The technical appendix keeps individual
  records, exact denominators and complete identifiers.
- **Visual Story** uses diagrams and plain-language explanations throughout,
  with linked timestamps and reported commits in Historical and original
  receipt timing in Live or Replay.

Choose **Light Edition** or **Dark Edition**. In Live or Replay, select the
full session, one interval or two periods before generating the preview. In
Historical, choose the preview for your format. For the Full report, clear
**Include technical appendix in PDF** to print only the main report. The
preview and HTML export keep the appendix.

Choose **Print** or **PDF / Print**, then **Save as PDF** in the browser. Use
A4 and default scale. Enable background graphics for Dark, and turn off
browser-added headers and footers when using Phaseflow’s page numbers.
**Numbered pages (Firefox)** applies to print from the app. If a numbered
layout cannot fit, Phaseflow opens the standard print layout.

Keep evidence JSON with the report for exact data. Live and Replay also offer
CSV and a report evidence ZIP containing the complete source recording and a
SHA-256 manifest. When the source is an imported recording, the report
evidence ZIP preserves the original capture bytes and the report identifies
those bytes by SHA-256. Reports and exports are generated on your device.
