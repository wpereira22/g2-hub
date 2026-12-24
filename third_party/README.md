# Code from other people in this repository

| What | Where | From | Licence |
|---|---|---|---|
| `wrapG2()` and its helpers `advance`, `isCJK`, `isBreakable` | `bridge/textfit.mjs` | [b-d](https://github.com/b-d-io/b-d), `src/g2.ts` | Apache-2.0, text in [b-d-LICENSE](b-d-LICENSE) |

Changed from the original: ported from TypeScript to JavaScript and fitted to this file's width function. The Apache
licence asks for that notice, for its text to travel with the code, and for the upstream `NOTICE` file if there is one.

b-d had no `NOTICE` file when this was checked in December 2026.

Everything else comes from npm at install time and is not copied here. `widths.json` holds letter widths measured by
this project in Even's simulator, and the pictures in `docs/canvas/` are captures of that simulator showing sample data.
