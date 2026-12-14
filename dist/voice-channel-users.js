// @description Shows who is in each voice channel when you hover a server icon, like normal Discord (Desktop)
// @version 1.6.1
// @author GautamMIH
// @permissions gateway
(() => {
  // plugins/voice-channel-users/src/index.ts
  var settings = phoenix.settings.define({
    style: {
      type: "select",
      title: "Show",
      options: [
        { value: "avatars", label: "Profile pictures" },
        { value: "names", label: "Names" },
        { value: "count", label: "How many" }
      ],
      default: "avatars",
      onChange: () => redrawTooltips()
    },
    maxShown: {
      type: "number",
      title: "Most people shown per channel",
      description: "The rest are summed up at the end.",
      default: 5,
      onChange: () => redrawTooltips()
    },
    tooltipRows: {
      type: "number",
      title: "Voice channels in server tooltips",
      description: "How many active voice channels to list when you hover a server icon, up to 5. 0 turns it off.",
      default: 3,
      onChange: () => redrawTooltips()
    },
    showChannelName: {
      type: "switch",
      title: "Show channel names in server tooltips",
      description: "Turn off to show only the speaker icon and the people in each channel.",
      default: true,
      onChange: () => redrawTooltips()
    },
    ownLine: {
      type: "switch",
      title: "People on their own line",
      description: "Puts the pictures or names under the channel name, so more fit before the tooltip's edge.",
      default: true,
      onChange: () => redrawTooltips()
    },
    debug: {
      type: "button",
      title: "What the plugin knows",
      description: "Lists who it thinks is in voice, per server and channel, and which events have arrived. Useful if someone is missing.",
      onPress() {
        void showKnown();
      }
    },
    includeSelf: {
      type: "switch",
      title: "Include yourself",
      default: true,
      onChange: () => redrawTooltips()
    }
  });
  var calls = /* @__PURE__ */ new Map();
  var people = /* @__PURE__ */ new Map();
  var looked = /* @__PURE__ */ new Set();
  var me = null;
  var channels = /* @__PURE__ */ new Map();
  var lookedChannels = /* @__PURE__ */ new Set();
  var lastLookupError = null;
  var obj = (v) => v && typeof v === "object" && !Array.isArray(v) ? v : null;
  var str = (v) => typeof v === "string" && v ? v : typeof v === "number" ? String(v) : null;
  var list = (v) => Array.isArray(v) ? v : [];
  var flushQueued = false;
  var tooltips = [];
  var dirtyGuilds = /* @__PURE__ */ new Set();
  var drawnGuilds = /* @__PURE__ */ new Set();
  function redrawTooltips() {
    for (const tooltip of tooltips) {
      tooltip?.update?.();
      for (const guild of drawnGuilds) tooltip?.update?.(guild);
    }
  }
  function redraw(channel, guild) {
    if (!channel) return;
    const g = guild ?? [...calls.values()].find((c) => c.channel === channel)?.guild;
    if (g) dirtyGuilds.add(g);
    if (flushQueued) return;
    flushQueued = true;
    void Promise.resolve().then(() => {
      flushQueued = false;
      const guilds = [...dirtyGuilds];
      dirtyGuilds.clear();
      for (const g2 of guilds) for (const tooltip of tooltips) tooltip?.update?.(g2);
    });
  }
  function remember(guild, member, user) {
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
  function track(user, call) {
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
  function callOf(state, guild) {
    const channel = str(state.channel_id);
    return channel ? { guild: str(state.guild_id) ?? guild, channel } : null;
  }
  function read(json, guild) {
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
  function end(ended) {
    for (const [user, call] of [...calls]) if (ended(call)) track(user, null);
  }
  var gateway = phoenix.gateway;
  var seen = /* @__PURE__ */ new Map();
  var missing = [];
  var listen = (event, run) => {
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
    end((call) => call.guild != null);
    read(p, null);
  });
  function passive(p) {
    const guild = str(p.guild_id);
    if (!guild) return;
    for (const member of list(p.updated_members)) remember(guild, obj(member), null);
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
  var pad = (id) => id.padStart(20, "0");
  function rememberChannel(c) {
    const id = str(c?.id);
    const name = str(c?.name);
    if (!c || !id || !name) return;
    channels.set(id, { name, position: typeof c.position === "number" ? c.position : 0 });
  }
  async function lookUpChannel(guild, channel) {
    if (channels.has(channel) || lookedChannels.has(channel)) return;
    lookedChannels.add(channel);
    try {
      const rows = await phoenix.stores.sql(
        "SELECT json_extract(CAST(v AS TEXT), '$.name') AS name, json_extract(CAST(v AS TEXT), '$.position') AS position FROM channels WHERE k = ? LIMIT 1",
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
  async function lookUp(guild, user) {
    if (looked.has(`${guild}:${user}`)) return;
    looked.add(`${guild}:${user}`);
    const known = people.get(user);
    try {
      if (!known?.name || known.avatar === void 0) {
        const rows = await phoenix.stores.sql(
          "SELECT coalesce(json_extract(CAST(v AS TEXT), '$.global_name'), json_extract(CAST(v AS TEXT), '$.username')) AS name, json_extract(CAST(v AS TEXT), '$.avatar') AS avatar FROM users WHERE k = ? LIMIT 1",
          pad(user)
        );
        const row = rows[0];
        if (row) people.set(user, { ...people.get(user), name: people.get(user)?.name ?? row.name ?? void 0, avatar: row.avatar });
      }
      if (guild && !people.has(`${guild}:${user}`)) {
        const rows = await phoenix.stores.sql(
          "SELECT json_extract(CAST(v AS TEXT), '$.nick') AS nick, json_extract(CAST(v AS TEXT), '$.avatar') AS avatar FROM members WHERE k = ? LIMIT 1",
          `${pad(guild)}:${pad(user)}`
        );
        const row = rows[0];
        if (row) people.set(`${guild}:${user}`, { name: row.nick ?? void 0, guildAvatar: row.avatar });
      }
    } catch (err) {
      looked.delete(`${guild}:${user}`);
      lastLookupError = String(err);
      phoenix.log.debug(`voice-channel-users: cache lookup for ${user}: ${err}`);
      return;
    }
    redraw(calls.get(user)?.channel);
  }
  var GREY = 4286612622;
  var PERSON = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><circle cx="12" cy="8" r="4"/><path d="M4 20c0-4 3.6-6.5 8-6.5s8 2.5 8 6.5z"/></svg>`;
  function nameOf(guild, user) {
    return guild && people.get(`${guild}:${user}`)?.name || people.get(user)?.name || "Someone";
  }
  function pictureUnknown(guild, user) {
    return people.get(user)?.avatar === void 0 && !(guild && people.get(`${guild}:${user}`)?.guildAvatar);
  }
  function avatarOf(guild, user) {
    const guildAvatar = guild ? people.get(`${guild}:${user}`)?.guildAvatar : null;
    if (guild && guildAvatar) {
      return `https://cdn.discordapp.com/guilds/${guild}/users/${user}/avatars/${guildAvatar}.png?size=32`;
    }
    const avatar = people.get(user)?.avatar;
    if (avatar) return `https://cdn.discordapp.com/avatars/${user}/${avatar}.png?size=32`;
    let index = 0;
    try {
      index = Number((BigInt(user) >> 22n) % 6n);
    } catch {
    }
    return `https://cdn.discordapp.com/embed/avatars/${index}.png`;
  }
  var SPEAKER = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><path d="M3 9v6h4l5 5V4L7 9H3zm13.5 3c0-1.77-1.02-3.29-2.5-4.03v8.05c1.48-.73 2.5-2.25 2.5-4.02zM14 3.23v2.06c2.89.86 5 3.54 5 6.71s-2.11 5.85-5 6.71v2.06c4.01-.91 7-4.49 7-8.77s-2.99-7.86-7-8.77z"/></svg>`;
  var VOICE_GREEN = 4280526170;
  var LIGHT = 4292599521;
  function activeChannels(guild) {
    const byChannel = /* @__PURE__ */ new Map();
    for (const [user, call] of calls) {
      if (call.guild !== guild) continue;
      if (!settings.includeSelf && user === me) continue;
      const users = byChannel.get(call.channel) ?? [];
      users.push(user);
      byChannel.set(call.channel, users);
    }
    return [...byChannel].map(([channel, users]) => ({ channel, users: users.sort() })).sort((a, b) => (channels.get(a.channel)?.position ?? 0) - (channels.get(b.channel)?.position ?? 0) || a.channel.localeCompare(b.channel));
  }
  var MAX_CHANNELS = 5;
  function splitRows() {
    return settings.ownLine && settings.showChannelName && settings.style !== "count";
  }
  function renderTooltipRow(guild, slot) {
    drawnGuilds.add(guild);
    const split = splitRows();
    const index = split ? Math.floor(slot / 2) : slot;
    const part = split ? slot % 2 === 0 ? "name" : "people" : "all";
    const rows = Math.min(MAX_CHANNELS, Math.max(0, Math.round(settings.tooltipRows) || 0));
    if (index >= rows) return null;
    const active = activeChannels(guild);
    const entry = active[index];
    if (!entry) return null;
    const hidden = index === rows - 1 ? active.length - rows : 0;
    const pieces = [];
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
      for (const u of shown) if (pictureUnknown(guild, u)) void lookUp(guild, u);
      pieces.push({
        text: "",
        icons: shown.map((u) => ({ svg: PERSON, color: GREY, uri: avatarOf(guild, u), radius: 64 }))
      });
      if (extra > 0) pieces.push({ text: `+${extra}`, color: GREY });
    }
    if (hidden > 0) pieces.push({ text: `· ${hidden} more`, color: GREY });
    return pieces;
  }
  if (phoenix.ui.addServerTooltip) {
    for (let index = 0; index < MAX_CHANNELS * 2; index++) {
      const row = index;
      tooltips.push(
        phoenix.ui.addServerTooltip({
          // Sunbird draws lower priorities first, so rows keep this order.
          priority: row,
          render: ({ guildId }) => renderTooltipRow(guildId, row)
        })
      );
    }
  } else {
    phoenix.log.warn("voice-channel-users: this Sunbird has no server tooltips; update Sunbird");
  }
  async function showKnown() {
    const byGuild = /* @__PURE__ */ new Map();
    for (const [user, call] of calls) {
      const guild = call.guild ?? "DMs and group calls";
      const chans = byGuild.get(guild) ?? /* @__PURE__ */ new Map();
      const users = chans.get(call.channel) ?? [];
      users.push(user);
      chans.set(call.channel, users);
      byGuild.set(guild, chans);
    }
    const lines = [
      `${calls.size} people in voice across ${byGuild.size} servers`,
      restored ? `(${restored} of them loaded from the last save when the plugin started)` : "",
      ""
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
  var guildOrNull = (guild) => guild === "DMs and group calls" ? null : guild;
  var SNAPSHOT_KEY = "snapshot";
  var SNAPSHOT_MAX_AGE_MS = 10 * 60 * 1e3;
  function save() {
    try {
      const inCall = new Set(calls.keys());
      const usedChannels = new Set([...calls.values()].map((c) => c.channel));
      const snapshot = {
        at: Date.now(),
        calls: [...calls],
        // Only what the tooltip needs: names and pictures of people in voice, and their channels.
        people: [...people].filter(([key]) => inCall.has(key.includes(":") ? key.split(":")[1] : key)),
        channels: [...channels].filter(([id]) => usedChannels.has(id))
      };
      phoenix.storage.set(SNAPSHOT_KEY, snapshot);
    } catch (err) {
      phoenix.log.debug(`voice-channel-users: couldn't save: ${err}`);
    }
  }
  var saveQueued = false;
  function scheduleSave() {
    if (saveQueued || !phoenix.storage) return;
    saveQueued = true;
    void Promise.resolve(phoenix.sleep?.(3e3)).catch(() => {
    }).then(() => {
      saveQueued = false;
      save();
    });
  }
  function restore() {
    if (!phoenix.storage) return 0;
    try {
      const snapshot = phoenix.storage.get(SNAPSHOT_KEY);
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
  var restored = restore();
  if (restored) phoenix.log.info(`voice-channel-users: brought back ${restored} people in voice from the last save`);
  listen("ready", (p) => {
    me = str(obj(p.user)?.id) ?? me;
    if (Array.isArray(p.guilds)) read(p.guilds, null);
  });
  void phoenix.stores.sql("SELECT json_extract(CAST(v AS TEXT), '$.id') AS id FROM meta WHERE k = 'me' LIMIT 1").then((rows) => {
    me = me ?? str(rows[0]?.id);
  }).catch(() => {
  });
  phoenix.onUnload(() => {
    save();
    for (const tooltip of tooltips) tooltip?.();
    tooltips.length = 0;
  });
})();
