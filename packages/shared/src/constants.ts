export const TICK_MS = 33;
export const VIEWPORT_W = 1280;
export const VIEWPORT_H = 704;
export const TILE = 32;
export const GROUND_CAP_H = 12; // .ground in design/system/tokens.css: ink lip + grass, then loam
export const PLAYER_W = 24;
export const PLAYER_H = 48;
export const RUN_SPEED = 260; // px/s
export const PATROL_SPEED = 60; // px/s — a mob ambles, so it reads as scenery next to a 260 px/s run
export const CLIMB_SPEED = 160; // px/s along a ladder; a game rule, not one of #6's four tuning knobs
export const JUMP_VELOCITY = 640; // px/s, positive = up
export const GRAVITY = 1800; // px/s^2, screen coords (+y is down)
export const REMOTE_LERP_MS = 100; // how far in the past remotes are rendered (1 lerp buffer ≈ 3 server ticks)
export const LOCAL_SMOOTH_MS = 65; // local prediction's error-correction decay; display-only
export const PING_INTERVAL_MS = 250; // ws keepalive probe cadence
export const PING_MAX_RETRIES = 2; // missed probes before the server terminates a client
export const MAX_PLAYERS = 64; // one map's seat limit; the channel list and the HUD print this same number
export const MAX_CHANNELS = 6; // the same map, six times; the channel list draws one row per channel
export const MAP_IS_FULL = 'Map is full'; // the room's own refusal at the cap; the client matches the server's own words on it
export const CHANNEL_LIST_TTL_MS = 1000; // how stale a channel population may look before a re-poll
export const TICK_P95_BUDGET_MS = 16; // a tick's wall-clock budget: half of TICK_MS, the capacity bar
export const TICK_STATS_WINDOW = 150; // ticks per percentile sample (≈5 s at TICK_MS = 33)
export const ATTACK_DAMAGE = 12; // hp one confirmed swing takes off a mob — three swings fell the 30 hp Bramblet
export const ATTACK_REACH = 40; // px of hitbox in front of the 24×48 box: nothing farther is ever hit
export const ATTACK_ACTIVE_MS = 180; // how long a swing's hitbox is live — just over five ticks, so it spans several hit loops
export const ATTACK_COOLDOWN_MS = 400; // dead time after a swing: a held attack key buys one hit, never a drain
export const MONSTER_RESPAWN_MS = 8000; // how long a killed mob stays off the map before it walks its patrol again
export const ENGAGED_MOB_MS = 3000; // a mob keeps the engaged-mob chip until this long after its last confirmed hit
// .announce has no CSS animation to end on, so this clock is the only thing that lets the banner go; the design leaves the duration to tuning and 3000 ms is its ceiling
export const ANNOUNCE_LIFETIME_MS = 3000;

// progression: the server owns these four numbers, the HUD only prints them (design/combat/)
export const HP_BASE = 60; // HP at level 1
export const HP_PER_LEVEL = 12; // added max HP per level past the first
export const EXP_BASE = 40; // EXP needed for level 2; level n needs EXP_BASE * n
export const MAX_LEVEL = 10; // the cap: no EXP is earned past it

// touch damage: a patrolling mob drains HP in discrete hits; the server owns all three numbers
export const TOUCH_DAMAGE = 10; // six touches kill a fresh level-1 player — a mob hurts, it does not insta-kill
export const HURT_INVULN_MS = 1000; // a beat after each touch before the next one lands, so contact drains in steps
export const RESPAWN_MS = 2500; // how long a body lies flat before it stands again at spawn

// saves: the room writes a signed-in seat's numbers on the clock of the tick it already runs
export const AUTOSAVE_MS = 5000; // the most progress a closed tab can lose; the tick is the only writer

// one session per account: how long a retired tab's socket stays up for the kicked patch to reach it
export const KICK_GRACE_MS = 250; // ≈7 ticks, comfortably under the PRD's second

// sound: design/sound/ allows exactly one volume knob and one seam window, both owned here
export const MASTER_VOLUME = 0.6; // the level every sound plays through, so no scene or file picks its own
export const SOUND_FADE_MS = 400; // the window cut off the end of a map's theme for its loop seam
