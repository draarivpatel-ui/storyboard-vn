# The Glass Meridian - Devpost Submission

## Elevator pitch

The Glass Meridian is a branching Ren'Py 8 visual novel whose exact script runs in both the desktop Ren'Py launcher and a zero-dependency browser runtime. Its built-in inspector and reachability lab turn narrative structure into verifiable evidence: labels, branches, endings, shortest routes, and proof exports are all audited.

## Links

- Live Demo: https://draarivpatel-ui.github.io/storyboard-vn/
- Repository: https://github.com/draarivpatel-ui/storyboard-vn

## 60-second judge demo script

- **0:00-0:12** Open the live demo and click **Run 30s Judge Demo** on the main menu. The live card runs the real parser, DAG reachability audit, ending proof, and SHA-256 verifier, then reports **4 of 4 endings reachable** and **0 deadlocks** with the full proof digest.
- **0:12-0:22** Click **New Expedition** and advance with Space to the first choice. Choose **"Offer to help her log the morning tide."** Point out the layered harbor stage, Mira's character art, and the typewriter dialogue. Open **Map** from the dock to show live `trust_score`, `calibration_drift`, and `lens_unlocked` gauges beside the story graph.
- **0:22-0:34** Return to **Menu**, then open **Script & Story Graph Inspector**. The textarea contains the real Ren'Py source. Show the **Audit**, **Graph**, and **Endings** tabs; the audit reruns as the source is edited.
- **0:34-0:47** Return to the menu and open **State-Space & Reachability Lab**. Point to the playthrough count and the table columns for **Ending**, **Reachable**, **Shortest**, **Paths**, **Share**, `trust_score`, `calibration_drift`, and `lens_unlocked`.
- **0:47-0:56** Use **Verify / tamper demo** in **Audited export**; the status reports a clean SHA-256 match and catches the forged payload. Then select an ending row and click **Step shortest route** to replay the provably shortest choice sequence as the finale.
- **0:56-1:00** Close on the key differentiator: the same `game/script.rpy` played in the browser also opens as a desktop Ren'Py 8 project.

## Inspiration

Visual novels are usually judged as narrative experiences, but their branching structure is also a software system. The inspiration was to treat a lighthouse mystery as both a story and a verifiable state machine, so players can enjoy the fiction while judges can inspect exactly how every route works.

The harbor setting gave the project a compact cast and a meaningful technical metaphor: small calibration mistakes compound until the glass fails, just as small narrative inconsistencies compound in branching fiction.

## What it does

The Glass Meridian is a playable visual novel in six scenes with three central characters and four endings. Choices update trust, calibration drift, lens access, and narrative flags, producing endings titled **Meridian Restored**, **Silent Observatory**, **Tidal Accord**, and **Glass Fracture**.

The browser edition includes rollback, dialogue history, save and load slots, auto-advance, skip modes, keyboard shortcuts, a live narrative map, an ending gallery, and editable script analysis. The reachability lab enumerates distinct playthroughs, ranks pivotal choices, replays shortest routes, creates share links, and exports JSON, CSV, and Markdown proof artifacts stamped with the same SHA-256 digest.

## How we built it

The story is written in authentic Ren'Py 8 script in `game/script.rpy`. The desktop project uses the normal Ren'Py launcher files in `game/`, while the browser runtime parses the same source with a zero-dependency JavaScript lexer, parser, compiler, and deterministic state machine. The browser does not use `eval()` or a remote runtime.

The web interface is static HTML, CSS, and JavaScript. Procedural SVG backgrounds and layered character expressions keep all artwork local and deterministic. The analysis stack combines static control-flow checks, Tarjan cycle detection, breadth-first interaction-state exploration, formula-safe CSV escaping, pure JavaScript SHA-256, and base64url share bookmarks. A strict content security policy keeps the runtime self-contained.

## Challenges

The hardest challenge was keeping two runtimes honest. Ren'Py has a large language, so the project uses a documented subset that both the desktop engine and the browser parser can execute without translation drift.

State-space analysis also needed careful boundaries. The archive menu intentionally loops, so the verifier has to detect productive cycles without treating every loop as a dead end. Export integrity required equal care: JSON, CSV, Markdown, the on-page fingerprint, and share links all have to describe the same proof rather than four loosely related summaries.

## Accomplishments

- Built one story source that runs in desktop Ren'Py 8 and in the browser.
- Implemented a browser Ren'Py subset parser and deterministic runtime with no external runtime dependencies.
- Added a live script inspector with audit, graph, endings, editing, reset, copy, and play controls.
- Added a reachability lab with enumerated playthroughs, shortest-route replay, pivot analysis, proof exports, self-tests, and tamper detection.
- Added an above-the-fold **Run 30s Judge Demo** button that proves all four endings reachable with zero deadlocks before the first playthrough.
- Kept all artwork local and procedural, with a strict CSP and no runtime CDN dependency.
- Documented verification through `README.md`, `NOTES.md`, and the deterministic `node:test` suite.

## What we learned

Narrative verification is most useful when it is visible inside the creative tool rather than hidden in a test report. Showing guards, reachable endings, shortest routes, and state ranges makes the story easier to reason about while it is being written.

We also learned that a small, explicit language subset can be a feature. It lets the project preserve real Ren'Py authorship while making browser execution and static analysis understandable.

## What's next

Useful next steps are broader Ren'Py syntax coverage, visual diffing between script revisions, imported custom-story analysis presets, more accessible graph navigation, and richer export visualizations. The desktop side could gain automated launcher-based lint evidence, while the web side could add saved scenario comparison and a shareable read-only inspector view.

## AI-assistance disclosure

AI assistance was used during implementation, debugging, test design, documentation, artwork generation workflows, and submission preparation. The source, narrative behavior, tests, security constraints, and final claims were reviewed against the repository by the project author.

## Local verification

Requires Node.js 18 or newer. The exact local test command is:

```bash
npm test
```

The `package.json` script runs `node --test` across the repository's deterministic unit, security, static integrity, and DOM smoke tests.
