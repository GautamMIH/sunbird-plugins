// Voice channel users: when you hover a server's icon, its tooltip lists each busy voice
// channel with the people in it, as round profile pictures, names, or a count, like normal
// Discord does.
//
// Who is where comes from the voice events Phoenix receives, like the bundled voice-indicator
// plugin; names and pictures come from those events and, failing that, from Phoenix's local
// cache. Neither Phoenix nor Discord can be asked who is in voice right now, so what the plugin
// knows is saved as it changes and loaded back when the plugin is turned off and on or updated,
// as long as the save is recent; a restart of Discord fills it in fresh either way.

const settings = phoenix.settings.define({
  style: {
    type: "select",
    title: "Show",
    options: [
      { value: "avatars", label: "Profile pictures" },
      { value: "names", label: "Names" },
      { value: "count", label: "How many" },
    ],
    default: "avatars",
    onChange: () => redrawTooltips(),
  },
  maxShown: {
    type: "number",
    title: "Most people shown per channel",
    description: "The rest are summed up at the end.",
    default: 5,
    onChange: () => redrawTooltips(),
  },
  tooltipRows: {
    type: "number",
    title: "Voice channels in server tooltips",
    description: "How many active voice channels to list when you hover a server icon, up to 5. 0 turns it off.",
    default: 3,
    onChange: () => redrawTooltips(),
  },
  showChannelName: {
    type: "switch",
    title: "Show channel names in server tooltips",
    description: "Turn off to show only the speaker icon and the people in each channel.",
    default: true,
    onChange: () => redrawTooltips(),
  },
  ownLine: {
    type: "switch",
    title: "People on their own line",
    description: "Puts the pictures or names under the channel name, so more fit before the tooltip's edge.",
    default: true,
    onChange: () => redrawTooltips(),
  },
  debug: {
    type: "button",
    title: "What the plugin knows",
    description: "Lists who it thinks is in voice, per server and channel, and which events have arrived. Useful if someone is missing.",
    onPress() {
      void showKnown();
    },
  },
  includeSelf: {
    type: "switch",
    title: "Include yourself",
    default: true,
    onChange: () => redrawTooltips(),
  },
});

interface Call {
  guild: string | null;
  channel: string;
}

interface Person {
  name?: string;
  avatar?: string | null;
  /** Server profile picture, which wins in that server. */
  guildAvatar?: string | null;
}

/** Where each user is in voice, by user ID. */
const calls = new Map<string, Call>();
/** What is known about each person, by `guild:user` for server profiles and by user ID. */
const people = new Map<string, Person>();
/** Users whose name or picture was looked up in the cache already. */
const looked = new Set<string>();
let me: string | null = null;
/** Channel names and positions, by channel ID. */
const channels = new Map<string, { name: string; position: number }>();
/** Channels whose name was looked up in the cache already. */
const lookedChannels = new Set<string>();
/** The last error from a cache lookup, for the "What the plugin knows" view. */
let lastLookupError: string | null = null;

type Json = Record<string, unknown>;
const obj = (v: unknown): Json | null => (v && typeof v === "object" && !Array.isArray(v) ? (v as Json) : null);
const str = (v: unknown): string | null => (typeof v === "string" && v ? v : typeof v === "number" ? String(v) : null);
const list = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);

// ---- Redrawing ---------------------------------------------------------------------------------

let flushQueued = false;

const tooltips: (Phoenix.Remover | null)[] = [];
const dirtyGuilds = new Set<string>();
/** Servers whose tooltip was drawn, since Phoenix keeps each one until it is asked again. */
const drawnGuilds = new Set<string>();

/** Asks for every server tooltip to be drawn again, after a setting changed. */
function redrawTooltips(): void {
  for (const tooltip of tooltips) {
    tooltip?.update?.();
    // Each server's tooltip is kept until its own update, so ask every one drawn so far.
    for (const guild of drawnGuilds) tooltip?.update?.(guild);
  }
}

/** Asks for the server tooltip showing `channel` to be drawn again, batched per tick. */
function redraw(channel: string | null | undefined, guild?: string | null): void {
  if (!channel) return;
  const g = guild ?? [...calls.values()].find((c) => c.channel === channel)?.guild;
  if (g) dirtyGuilds.add(g);
  if (flushQueued) return;
  flushQueued = true;
  void Promise.resolve().then(() => {
    flushQueued = false;
    const guilds = [...dirtyGuilds];
    dirtyGuilds.clear();
    for (const g of guilds) for (const tooltip of tooltips) tooltip?.update?.(g);
  });
}

// ---- Tracking who is where ---------------------------------------------------------------------

/** Remembers a person from a member or user object, wherever one came with the event. */
function remember(guild: string | null, member: Json | null, user: Json | null): void {
  const u = user ?? obj(member?.user);
  const id = str(u?.id) ?? str(member?.user_id);
  if (!id) return;
  if (u) {
    const known = people.get(id) ?? {};
    const name = str(u.global_name) ?? str(u.username);
    if (name) known.name = name;
    if ("avatar" in u) known.avatar = str(u.avatar);
    people.set(id, known);
  }
  if (guild && member) {
    const key = `${guild}:${id}`;
    const known = people.get(key) ?? {};
    const nick = str(member.nick);
    if (nick) known.name = nick;
    if ("avatar" in member) known.guildAvatar = str(member.avatar);
    people.set(key, known);
  }
}

function track(user: string, call: Call | null): void {
  const before = calls.get(user);
  if (call) calls.set(user, call);
  else calls.delete(user);
  if (before?.channel !== call?.channel || before?.guild !== call?.guild) {
    scheduleSave();
    redraw(before?.channel, before?.guild);
    redraw(call?.channel, call?.guild);
    if (call) {
      void lookUp(call.guild, user);
      if (call.guild) void lookUpChannel(call.guild, call.channel);
    }
  }
}

/** The call a voice state reports, none once it has left its channel. */
function callOf(state: Json, guild: string | null): Call | null {
  const channel = str(state.channel_id);
  return channel ? { guild: str(state.guild_id) ?? guild, channel } : null;
}

/** Reads voice states wherever a payload carries them: a bare state, a `voice_states` list,
 *  a list of either, or a `guilds` list of those. Also picks up `members` lists for names. */
function read(json: unknown, guild: string | null): void {
  if (Array.isArray(json)) {
    for (const item of json) read(item, guild);
    return;
  }
  const o = obj(json);
  if (!o) return;
  const here = str(o.guild_id) ?? (o.voice_states || o.members ? str(o.id) : null) ?? guild;
  for (const member of list(o.members)) remember(here, obj(member), null);
  for (const channel of list(o.channels)) rememberChannel(obj(channel));
  const user = str(o.user_id);
  if (user) {
    remember(here, obj(o.member), null);
    track(user, callOf(o, here));
  }
  if (o.voice_states) read(o.voice_states, here);
  if (o.guilds) read(o.guilds, null);
}

/** Ends every call matching `ended`. */
function end(ended: (call: Call) => boolean): void {
  for (const [user, call] of [...calls]) if (ended(call)) track(user, null);
}

const gateway = phoenix.gateway as unknown as Record<string, Phoenix.Sig<unknown> | undefined>;
/** How many of each event arrived, for the "What the plugin knows" view. */
const seen = new Map<string, number>();
const missing: string[] = [];
const listen = (event: string, run: (payload: Json) => void): void => {
  const sig = gateway[event];
  if (!sig) {
    missing.push(event);
    phoenix.log.warn(`voice-channel-users: ${event} is not in this build`);
    return;
  }
  phoenix.on(sig, (payload) => {
    seen.set(event, (seen.get(event) ?? 0) + 1);
    try {
      const o = obj(payload);
      if (o) run(o);
    } catch (err) {
      phoenix.log.warn(`voice-channel-users: ${event}: ${err}`);
    }
  });
};

listen("voiceStateUpdate", (p) => read(p, null));
listen("voiceStateUpdateBatch", (p) => read(p, null));
listen("guildCreate", (p) => read(p, null));
listen("readySupplemental", (p) => {
  // Every server's calls as of login, so it replaces what a reconnect missed.
  end((call) => call.guild != null);
  read(p, null);
});
/** Voice changes in servers that aren't open: deltas, and sometimes the full list. */
function passive(p: Json): void {
  const guild = str(p.guild_id);
  if (!guild) return;
  for (const member of list(p.updated_members)) remember(guild, obj(member), null);
  // A full list replaces what was known about that server.
  if (Array.isArray(p.voice_states)) {
    end((call) => call.guild === guild);
    read({ guild_id: guild, voice_states: p.voice_states, members: p.members }, guild);
  }
  for (const state of list(p.updated_voice_states)) {
    const s = obj(state);
    const user = str(s?.user_id);
    if (s && user) track(user, callOf(s, guild));
  }
  for (const removed of list(p.removed_voice_states)) {
    const user = str(removed);
    if (user && calls.get(user)?.guild === guild) track(user, null);
  }
}
listen("passiveUpdateV2", passive);
listen("passiveUpdateV1", passive);
listen("guildDelete", (p) => {
  // An outage marks a server unavailable while it lasts; only leaving it ends its calls.
  if (p.unavailable === true) return;
  const guild = str(p.id);
  if (guild) end((call) => call.guild === guild);
});
listen("channelUpdate", (p) => {
  rememberChannel(p);
  redraw(str(p.id), str(p.guild_id));
});
listen("channelCreate", (p) => rememberChannel(p));
listen("channelDelete", (p) => {
  const channel = str(p.id);
  if (channel) end((call) => call.channel === channel);
});

const pad = (id: string) => id.padStart(20, "0");

function rememberChannel(c: Json | null): void {
  const id = str(c?.id);
  const name = str(c?.name);
  if (!c || !id || !name) return;
  channels.set(id, { name, position: typeof c.position === "number" ? c.position : 0 });
}

/** Fills in a channel's name from Phoenix's cache when no event brought it. */
async function lookUpChannel(guild: string, channel: string): Promise<void> {
  if (channels.has(channel) || lookedChannels.has(channel)) return;
  lookedChannels.add(channel);
  try {
    const rows = await phoenix.stores.sql<{ name: string | null; position: number | null }>(
      "SELECT json_extract(CAST(v AS TEXT), '$.name') AS name, json_extract(CAST(v AS TEXT), '$.position') AS position " +
        "FROM channels WHERE k = ? LIMIT 1",
      `${pad(guild)}:${pad(channel)}`
    );
    const row = rows[0];
    if (row?.name) channels.set(channel, { name: row.name, position: Number(row.position) || 0 });
  } catch (err) {
    lookedChannels.delete(channel);
    lastLookupError = String(err);
    phoenix.log.debug(`voice-channel-users: cache lookup for channel ${channel}: ${err}`);
    return;
  }
  redraw(channel, guild);
}

/** Fills in a name and picture from Phoenix's cache when no event brought them. */
async function lookUp(guild: string | null, user: string): Promise<void> {
  if (looked.has(`${guild}:${user}`)) return;
  looked.add(`${guild}:${user}`);
  const known = people.get(user);
  try {
    if (!known?.name || known.avatar === undefined) {
      const rows = await phoenix.stores.sql<{ name: string | null; avatar: string | null }>(
        "SELECT coalesce(json_extract(CAST(v AS TEXT), '$.global_name'), json_extract(CAST(v AS TEXT), '$.username')) AS name, " +
          "json_extract(CAST(v AS TEXT), '$.avatar') AS avatar FROM users WHERE k = ? LIMIT 1",
        pad(user)
      );
      const row = rows[0];
      if (row) people.set(user, { ...people.get(user), name: people.get(user)?.name ?? row.name ?? undefined, avatar: row.avatar });
    }
    if (guild && !people.has(`${guild}:${user}`)) {
      const rows = await phoenix.stores.sql<{ nick: string | null; avatar: string | null }>(
        "SELECT json_extract(CAST(v AS TEXT), '$.nick') AS nick, json_extract(CAST(v AS TEXT), '$.avatar') AS avatar " +
          "FROM members WHERE k = ? LIMIT 1",
        `${pad(guild)}:${pad(user)}`
      );
      const row = rows[0];
      if (row) people.set(`${guild}:${user}`, { name: row.nick ?? undefined, guildAvatar: row.avatar });
    }
  } catch (err) {
    // Right after login the cache may not be there yet; try again next time they move.
    looked.delete(`${guild}:${user}`);
    lastLookupError = String(err);
    phoenix.log.debug(`voice-channel-users: cache lookup for ${user}: ${err}`);
    return;
  }
  redraw(calls.get(user)?.channel);
}

// ---- Drawing ----------------------------------------------------------------------------------

const GREY = 0xff80848e;
/** A person silhouette, drawn where a profile picture can't be. */
const PERSON = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><circle cx="12" cy="8" r="4"/><path d="M4 20c0-4 3.6-6.5 8-6.5s8 2.5 8 6.5z"/></svg>`;

function nameOf(guild: string | null, user: string): string {
  return (guild && people.get(`${guild}:${user}`)?.name) || people.get(user)?.name || "Someone";
}

/** Whether neither an event nor the cache has said what someone's picture is yet. */
function pictureUnknown(guild: string | null, user: string): boolean {
  return people.get(user)?.avatar === undefined && !(guild && people.get(`${guild}:${user}`)?.guildAvatar);
}

/** The profile picture Discord would show in that server. */
function avatarOf(guild: string | null, user: string): string {
  const guildAvatar = guild ? people.get(`${guild}:${user}`)?.guildAvatar : null;
  if (guild && guildAvatar) {
    return `https://cdn.discordapp.com/guilds/${guild}/users/${user}/avatars/${guildAvatar}.png?size=32`;
  }
  const avatar = people.get(user)?.avatar;
  if (avatar) return `https://cdn.discordapp.com/avatars/${user}/${avatar}.png?size=32`;
  // Discord's default pictures, picked by ID for accounts without the old discriminator.
  let index = 0;
  try {
    index = Number((BigInt(user) >> 22n) % 6n);
  } catch {}
  return `https://cdn.discordapp.com/embed/avatars/${index}.png`;
}

/** A speaker, before each voice channel's name in server tooltips. */
const SPEAKER = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><path d="M3 9v6h4l5 5V4L7 9H3zm13.5 3c0-1.77-1.02-3.29-2.5-4.03v8.05c1.48-.73 2.5-2.25 2.5-4.02zM14 3.23v2.06c2.89.86 5 3.54 5 6.71s-2.11 5.85-5 6.71v2.06c4.01-.91 7-4.49 7-8.77s-2.99-7.86-7-8.77z"/></svg>`;
const VOICE_GREEN = 0xff23a55a;
const LIGHT = 0xffdbdee1;

/** The server's voice channels with people in them, in channel-list order. */
function activeChannels(guild: string): { channel: string; users: string[] }[] {
  const byChannel = new Map<string, string[]>();
  for (const [user, call] of calls) {
    if (call.guild !== guild) continue;
    if (!settings.includeSelf && user === me) continue;
    const users = byChannel.get(call.channel) ?? [];
    users.push(user);
    byChannel.set(call.channel, users);
  }
  return [...byChannel]
    .map(([channel, users]) => ({ channel, users: users.sort() }))
    .sort((a, b) => (channels.get(a.channel)?.position ?? 0) - (channels.get(b.channel)?.position ?? 0) || a.channel.localeCompare(b.channel));
}

/** Most busy voice channels a tooltip lists. */
const MAX_CHANNELS = 5;

/** Whether each channel takes two rows: its name, then the people under it. */
function splitRows(): boolean {
  return settings.ownLine && settings.showChannelName && settings.style !== "count";
}

/** Tooltip slot `slot` of a server: with split rows, even slots are channel names and odd
 *  slots the people in them; otherwise each slot is a whole channel. */
function renderTooltipRow(guild: string, slot: number): Phoenix.Rendered[] | null {
  drawnGuilds.add(guild);
  const split = splitRows();
  const index = split ? Math.floor(slot / 2) : slot;
  const part: "all" | "name" | "people" = split ? (slot % 2 === 0 ? "name" : "people") : "all";
  const rows = Math.min(MAX_CHANNELS, Math.max(0, Math.round(settings.tooltipRows) || 0));
  if (index >= rows) return null;
  const active = activeChannels(guild);
  const entry = active[index];
  if (!entry) return null;
  // The last channel also says how many more are busy than there are rows for.
  const hidden = index === rows - 1 ? active.length - rows : 0;

  const pieces: Phoenix.Rendered[] = [];
  if (part !== "people") {
    pieces.push({ text: "", icons: [{ svg: SPEAKER, color: VOICE_GREEN }] });
    if (settings.showChannelName) {
      const name = channels.get(entry.channel)?.name;
      if (!name) void lookUpChannel(guild, entry.channel);
      pieces.push({ text: name ?? "Voice channel", color: LIGHT });
    }
    if (part === "name") return pieces;
  }

  const max = Math.max(1, Math.round(settings.maxShown) || 5);
  const shown = entry.users.slice(0, max);
  const extra = entry.users.length - shown.length;
  if (settings.style === "count") {
    pieces.push({ text: `${entry.users.length}`, color: GREY });
  } else if (settings.style === "names") {
    const names = shown.map((u) => nameOf(guild, u)).join(", ");
    pieces.push({ text: extra > 0 ? `${names} +${extra}` : names, color: GREY });
  } else {
    // Anyone whose picture isn't known yet is looked up again, for when the cache wasn't ready
    // the first time or the person came back from a save without one.
    for (const u of shown) if (pictureUnknown(guild, u)) void lookUp(guild, u);
    pieces.push({
      text: "",
      icons: shown.map((u) => ({ svg: PERSON, color: GREY, uri: avatarOf(guild, u), radius: 64 })),
    });
    if (extra > 0) pieces.push({ text: `+${extra}`, color: GREY });
  }
  if (hidden > 0) pieces.push({ text: `· ${hidden} more`, color: GREY });
  return pieces;
}

if (phoenix.ui.addServerTooltip) {
  // Two rows per busy voice channel (name, then people), up to the most the setting can ask for.
  for (let index = 0; index < MAX_CHANNELS * 2; index++) {
    const row = index;
    tooltips.push(
      phoenix.ui.addServerTooltip({
        // Sunbird draws lower priorities first, so rows keep this order.
        priority: row,
        render: ({ guildId }) => renderTooltipRow(guildId, row),
      })
    );
  }
} else {
  phoenix.log.warn("voice-channel-users: this Sunbird has no server tooltips; update Sunbird");
}

async function showKnown(): Promise<void> {
  const byGuild = new Map<string, Map<string, string[]>>();
  for (const [user, call] of calls) {
    const guild = call.guild ?? "DMs and group calls";
    const chans = byGuild.get(guild) ?? new Map<string, string[]>();
    const users = chans.get(call.channel) ?? [];
    users.push(user);
    chans.set(call.channel, users);
    byGuild.set(guild, chans);
  }
  const lines = [
    `${calls.size} people in voice across ${byGuild.size} servers`,
    restored ? `(${restored} of them loaded from the last save when the plugin started)` : "",
    "",
  ].filter((line, i) => i !== 1 || line);
  for (const [guild, chans] of byGuild) {
    lines.push(`Server ${guild}`);
    for (const [channel, users] of chans) {
      const name = channels.get(channel)?.name ?? `channel ${channel}`;
      const named = users.map((u) => nameOf(guildOrNull(guild), u) + (pictureUnknown(guildOrNull(guild), u) ? " (no picture yet)" : ""));
      lines.push(`  ${name} (${users.length}): ${named.join(", ")}`);
    }
  }
  lines.push("", "Events received:");
  for (const [event, n] of [...seen].sort()) lines.push(`  ${event}: ${n}`);
  if (missing.length) lines.push(`  not in this build: ${missing.join(", ")}`);
  if (lastLookupError) lines.push("", `Last cache lookup error: ${lastLookupError}`);
  const text = lines.join("\n");
  phoenix.log.info(`voice-channel-users: ${text}`);
  const picked = await phoenix.ui.showSheet({ title: "Voice channel users", text, monospace: true, options: ["Copy", "Close"] });
  if (picked === 0) phoenix.ui.copy(text);
}
const guildOrNull = (guild: string) => (guild === "DMs and group calls" ? null : guild);

// ---- Surviving a reload --------------------------------------------------------------------------

const SNAPSHOT_KEY = "snapshot";
/** How old a save may be and still be loaded: long enough for an update or an off-and-on,
 *  short enough that people who left meanwhile don't linger. */
const SNAPSHOT_MAX_AGE_MS = 10 * 60 * 1000;

interface Snapshot {
  at: number;
  calls: [string, Call][];
  people: [string, Person][];
  channels: [string, { name: string; position: number }][];
}

function save(): void {
  try {
    const inCall = new Set(calls.keys());
    const usedChannels = new Set([...calls.values()].map((c) => c.channel));
    const snapshot: Snapshot = {
      at: Date.now(),
      calls: [...calls],
      // Only what the tooltip needs: names and pictures of people in voice, and their channels.
      people: [...people].filter(([key]) => inCall.has(key.includes(":") ? key.split(":")[1] : key)),
      channels: [...channels].filter(([id]) => usedChannels.has(id)),
    };
    phoenix.storage.set(SNAPSHOT_KEY, snapshot);
  } catch (err) {
    phoenix.log.debug(`voice-channel-users: couldn't save: ${err}`);
  }
}

let saveQueued = false;
/** Saves a few seconds after a change, once for a burst of changes. */
function scheduleSave(): void {
  if (saveQueued || !phoenix.storage) return;
  saveQueued = true;
  void Promise.resolve(phoenix.sleep?.(3000))
    .catch(() => {})
    .then(() => {
      saveQueued = false;
      save();
    });
}

/** Loads the last save when it is recent; returns how many people it brought back. */
function restore(): number {
  if (!phoenix.storage) return 0;
  try {
    const snapshot = phoenix.storage.get<Snapshot>(SNAPSHOT_KEY);
    if (!snapshot || typeof snapshot.at !== "number") return 0;
    if (Date.now() - snapshot.at > SNAPSHOT_MAX_AGE_MS) return 0;
    for (const [key, person] of snapshot.people ?? []) if (!people.has(key)) people.set(key, person);
    for (const [id, channel] of snapshot.channels ?? []) if (!channels.has(id)) channels.set(id, channel);
    let count = 0;
    for (const [user, call] of snapshot.calls ?? []) {
      if (calls.has(user)) continue;
      calls.set(user, call);
      count++;
    }
    if (count) redrawTooltips();
    return count;
  } catch (err) {
    phoenix.log.debug(`voice-channel-users: couldn't load the last save: ${err}`);
    return 0;
  }
}

const restored = restore();
if (restored) phoenix.log.info(`voice-channel-users: brought back ${restored} people in voice from the last save`);

// Your own ID, for the "Include yourself" setting: from login, or the cache if already logged in.
listen("ready", (p) => {
  me = str(obj(p.user)?.id) ?? me;
  // Servers that arrive with login can carry who is already in voice.
  if (Array.isArray(p.guilds)) read(p.guilds, null);
});
void phoenix.stores
  .sql<{ id: string | null }>("SELECT json_extract(CAST(v AS TEXT), '$.id') AS id FROM meta WHERE k = 'me' LIMIT 1")
  .then((rows) => {
    me = me ?? str(rows[0]?.id);
  })
  .catch(() => {});

phoenix.onUnload(() => {
  save();
  for (const tooltip of tooltips) tooltip?.();
  tooltips.length = 0;
});
