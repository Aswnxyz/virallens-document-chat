# AI-assisted development log

Record actual design and implementation decisions here. For each entry, capture the milestone, AI contribution, human decision or review, and the evidence available. If an AI mistake is identified, record the faulty suggestion or action, how it was detected, the correction, and the confirming result. Do not fabricate examples.

| Milestone | AI contribution | Decision or review | Evidence |
|---|---|---|---|
| Planning | Drafted and consolidated the product and engineering architecture | The user approved the canonical eight-section architecture and authorized G0 only | [Approved architecture](docs/architecture.md) |
| G0 | Used a Node one-liner with shell quoting that PowerShell passed incorrectly | Corrected the command to use a single-quoted PowerShell argument and doubled embedded single quotes | The original command failed with `SyntaxError: Unexpected end of input`; the corrected command returned total RAM, free RAM, platform, and architecture |
| G0 | Pinned React and React DOM to 19.2.0 in the first web manifest | Dependency review identified the older patch. Updated both to 19.2.9 before the final lockfile verification. | [React 19.2.9 release](https://github.com/react/react/releases/tag/v19.2.9) and the successful frozen install |
| G0 | The first isolated embedding test attempted to start a Node test subprocess under restricted permissions | Set test isolation to `none` for the network-disabled run, keeping child-process permission disabled | The first run failed with `ERR_ACCESS_DENIED` for ChildProcess. The rerun returned a normalized 384-dimensional vector. |
| G0 Docker handoff | Passed a Windows filesystem path to PDF.js when changing the synthetic renderer to use bundled fonts | Used an absolute path with forward slashes. This meets PDF.js's trailing slash requirement and remains readable by Node's filesystem API. The render test checks for visible ink. | The unnormalized path failed with `Invalid factory url`. A URI string rendered with a font-loading warning. The final smoke check exercises the normalized path. |
| G0 host sampling | Called the repository's Node-based host sampler from Windows PowerShell even though the measurement did not need Node | Used Windows physical-memory counters through PowerShell. Kept the project version pin and container runtime. | Invoking the host version-manager shim in the repo reproduced `Node.js v24.x.x is not installed or cannot be found`. The replacement sampler runs without the Node shim. |

The command mistake above is a development log entry. Keep a specific implementation mistake with a test or review finding for the assignment if one is identified.
