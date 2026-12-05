# Phaseflow notices

## Helyx redistribution policy

- **Source code** — Original Phaseflow source code is covered by the
  [MIT License](LICENSE).
- **Branding** — Helyx reserves its branding and the Convergence identity,
  including the mark, favicon and wordmark. Distribution of those assets
  alongside Phaseflow is authorized.
- **Illustrations** — Original Phaseflow illustrations, including the Visual
  Story artwork, may be redistributed with attribution to Helyx.
- **Reports** — Original Phaseflow reports may be shared with their sources
  and scientific qualifications preserved.

These permissions cover original Helyx materials only. Third-party materials,
including any included in an illustration or report, remain subject to their
respective terms.

The README screenshots are credited to Helyx. The overview shows the idle
application, and the Replay screenshot uses invented votes.

## RIPEMD-160

Phaseflow's JavaScript adapter in [site/ripemd160.mjs](site/ripemd160.mjs)
implements RIPEMD-160 for 32-byte SHA-256 digests when deriving CometBFT
secp256k1 consensus addresses. The algorithm, including its schedules and
constants, is described by Hans Dobbertin, Antoon Bosselaers and Bart Preneel
in [RIPEMD-160, a strengthened version of RIPEMD](https://homes.esat.kuleuven.be/~bosselae/ripemd160.html).
The adapter was written for Phaseflow with reference to the Go Authors'
[`ripemd160/ripemd160block.go` in `golang.org/x/crypto` v0.28.0](https://github.com/golang/crypto/blob/v0.28.0/ripemd160/ripemd160block.go).
The upstream source notice and the full
[BSD 3-Clause license](site/licenses/Go-BSD-3-Clause.txt) accompany the adapter.

## Bundled data

The software license covers Phaseflow code. Rights in source records and
third-party names remain with their respective holders. Provider names
identify the source of the records.

| Files | Provenance |
| --- | --- |
| `site/guide/synthetic-session.json` | Helyx practice recording with invented votes. |
| `site/historical/genesis-activity-case.json`, `genesis-overview-example.json`, `upgrade-case.json` | Genesis L1 public RPC records collected and packaged by Helyx. |
| `site/historical/archive-example.json` | Observation from the LiveRaveN archive RPC and LCD for Genesis L1. |
| `site/recorded.json` | Bundled Genesis L1 RPC capture, including reported commit and validator records. |
| `tests/fixtures/identity-14128254.json`, `tests/fixtures/FIRST_VOTE.json` | Public Genesis L1 RPC and LCD test fixtures containing consensus and validator metadata. |

The bundled studies retain provider provenance. Structural and commitment
checks are distinct from independent chain and signature verification.

## Redistribution review

The bundled public-chain records contain ledger and consensus observations
obtained through Genesis L1 RPC or the LiveRaveN archive. Provider-reported
fields and validator metadata retain their provenance. Public access,
attribution and the software licenses do not establish redistribution
permission for provider responses or third-party material.

A redistribution basis for the bundled Genesis L1 and LiveRaveN records and
provider-derived test fixtures remains to be confirmed before publication.

## Release decision

Phaseflow includes small, attributed samples of publicly accessible
blockchain records for scientific research, education and reproducibility.
The maintainer has approved their inclusion in v1.0.0.

Specific provider redistribution terms have not been independently
confirmed. This decision does not imply provider endorsement or
grant additional rights over third-party materials.
