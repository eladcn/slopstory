# design/

The team's Figma. Static HTML mocks on the product's own stylesheet, their screenshots, and the
spec beside them. Nothing here is product code; the client imports `system/tokens.css` and
otherwise draws these itself.

| Folder | What it is |
| --- | --- |
| `system/` | The style guide and design system: `tokens.css` (palette, tile and sprite size, type, spacing, shape, elevation) and `components.html` (every core component, every state). Every value a screen uses is named here. |
| `hud/` | Step 1's playing screen: the HUD at 1280 wide, all six states, with the flow, the exact copy and the accessibility notes. |
| `combat/` | The same screen with combat on it (step 2): the mob and its HP read, the player's HP and EXP meters, hit/kill floats, level-up, death and respawn — ten states at 1280 wide, plus `mob-anatomy.html`, the mob's 16x16 source grid and bar anatomy. |
| `account/` | PRD #48's account gate: register/sign-in, character creation with its validation words, the Continue screen, the one-session notice and the guest path — seventeen states at 1280 wide, plus the form controls they added to the system. |
| `world/` | PRD #25's world screens: the populated-crowd target screenshot and its four sibling states, the hero/mob frame anatomy with the pivot and facing contract, the parallax layer plan, and the channel list in five states. `frames.json` holds the frame bitmaps as data for the atlas generator; `sprites.css` renders the same bitmaps for the mocks. |

Rules for anyone adding to this folder:

- One directory per design, on a pull request of its own. A mock is HTML + CSS that links the
  stylesheet by relative path — no script framework, nothing from another host.
- Draw every state a screen can be in (empty, loading, error, success), one after another, under a
  heading naming it, and screenshot each at 1280 wide (phones are out of scope).
- State the look by token name. A value the system lacks is defined in the system, and listed under
  **System changes** in the design that needed it.
- Original art only: no MapleStory sprites, UI art, names or traced lookalikes (team brief, README).
