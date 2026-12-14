// @description Sends long text as normal messages instead of a message.txt file, split to fit Discord's limit (Desktop)
// @version 1.1.0
// @author GautamMIH
// @permissions messages discord
(() => {
  // plugins/paste-as-text/src/index.ts
  var settings = phoenix.settings.define({
    text: {
      type: "text",
      title: "Text to send",
      description: "Paste your text here, then press the Paste as text button in the message box of the channel to send it to.",
      multiline: true,
      default: ""
    },
    maxLength: {
      type: "select",
      title: "Characters per message",
      description: "Use 4000 only if you have Nitro; Discord refuses longer messages.",
      options: [
        { value: "2000", label: "2000 (everyone)" },
        { value: "4000", label: "4000 (Nitro)" }
      ],
      default: "2000"
    },
    delaySeconds: {
      type: "number",
      title: "Seconds between messages",
      description: "Keeps long text under Discord's rate limit. Around 1 second is safe.",
      default: 1.2
    },
    splitMessageBox: {
      type: "switch",
      title: "Split long messages from the message box",
      description: "When a message you send from the message box is over the limit, send it as several messages instead. Only works if Phoenix sends it as text rather than as a file.",
      default: true
    },
    silentMentions: {
      type: "switch",
      title: "Don't ping mentions",
      description: "Sends @mentions in the text without notifying anyone.",
      default: false
    }
  });
  var TAG = "paste-as-text:";
  var len = (s) => [...s].length;
  var FENCE = "```";
  var togglesFence = (line) => line.trimStart().startsWith(FENCE) && (line.split(FENCE).length - 1) % 2 === 1;
  function hardSplit(line, room) {
    const parts = [];
    let rest = [...line];
    while (rest.length > room) {
      let cut = rest.lastIndexOf(" ", room);
      if (cut < room / 2) cut = room;
      parts.push(rest.slice(0, cut).join("").trimEnd());
      rest = rest.slice(cut);
      while (rest[0] === " ") rest.shift();
    }
    if (rest.length) parts.push(rest.join(""));
    return parts;
  }
  function splitText(text, max) {
    const chunks = [];
    let cur = [];
    let curLen = 0;
    let fence = null;
    let carried = 0;
    const start = () => {
      cur = fence ? [fence] : [];
      curLen = fence ? len(fence) : 0;
      carried = cur.length;
    };
    const flush = (closing) => {
      if (cur.length > carried) chunks.push(cur.join("\n") + (closing && fence ? `
${FENCE}` : ""));
      start();
    };
    const add = (line) => {
      const next = togglesFence(line) ? fence ? null : line.trim() : fence;
      const extra = (cur.length ? 1 : 0) + len(line);
      if (curLen + extra + (next ? FENCE.length + 1 : 0) <= max) {
        cur.push(line);
        curLen += extra;
        fence = next;
        return;
      }
      if (cur.length > carried) {
        flush(true);
        add(line);
        return;
      }
      const room = Math.max(50, max - (fence ? len(fence) + 1 + FENCE.length + 1 : 0));
      for (const part of hardSplit(line, room)) {
        if (cur.length > carried) flush(true);
        cur.push(part);
        curLen += (cur.length > 1 ? 1 : 0) + len(part);
      }
    };
    start();
    for (const line of text.replace(/\r\n?/g, "\n").split("\n")) add(line);
    flush(false);
    return chunks.filter((c) => c.trim().length > 0);
  }
  var sending = false;
  var stopRequested = false;
  async function send(channelId, chunks) {
    sending = true;
    stopRequested = false;
    let sent = 0;
    try {
      for (const content of chunks) {
        if (stopRequested) break;
        const body = { content };
        if (settings.silentMentions) body.allowed_mentions = { parse: [] };
        let res = await phoenix.discord.post(`/channels/${channelId}/messages`, body);
        if (res.status === 429) {
          const wait = Number(res.json()?.retry_after ?? 2);
          await phoenix.sleep(Math.ceil(wait * 1e3) + 250);
          res = await phoenix.discord.post(`/channels/${channelId}/messages`, body);
        }
        if (!res.ok) {
          const reason = res.json()?.message ?? res.text();
          throw new Error(`Discord refused message ${sent + 1} (${res.status}): ${reason}`);
        }
        sent++;
        if (sent < chunks.length) await phoenix.sleep(Math.max(0.3, settings.delaySeconds) * 1e3);
      }
      phoenix.ui.toast(
        stopRequested ? `Stopped after ${sent} of ${chunks.length} messages` : `Sent as ${sent} message${sent === 1 ? "" : "s"}`
      );
    } catch (err) {
      phoenix.log.warn(`${TAG} ${err}`);
      await phoenix.ui.showSheet({
        title: "Paste as text",
        text: `${err}

${sent} of ${chunks.length} messages were sent.`,
        options: ["OK"]
      });
    } finally {
      sending = false;
    }
  }
  async function onPress(ctx) {
    if (sending) {
      const choice2 = await phoenix.ui.showSheet({
        title: "Paste as text",
        text: "Still sending the last text.",
        options: [{ label: "Stop sending", danger: true }, "Keep going"]
      });
      if (choice2 === 0) stopRequested = true;
      return;
    }
    const channelId = ctx.channelId;
    if (!channelId) {
      phoenix.ui.toast("Open a channel first");
      return;
    }
    const text = settings.text;
    if (!text.trim()) {
      phoenix.ui.toast("Paste your text into Paste as text's settings first");
      return;
    }
    const max = Number(settings.maxLength) || 2e3;
    const chunks = splitText(text, max);
    if (chunks.length === 0) return;
    if (chunks.length === 1) {
      await send(channelId, chunks);
      return;
    }
    const preview = chunks.map((c, i) => `── Message ${i + 1} of ${chunks.length} (${len(c)} characters) ──
${c.length > 300 ? `${c.slice(0, 300)}…` : c}`).join("\n\n");
    const choice = await phoenix.ui.showSheet({
      title: `Send as ${chunks.length} messages?`,
      text: preview,
      options: [`Send ${chunks.length} messages`, "Cancel"]
    });
    if (choice === 0) await send(channelId, chunks);
  }
  var ICON = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M9 4h6a1 1 0 0 1 1 1v1H8V5a1 1 0 0 1 1-1Z"/><path d="M16 5h2a1 1 0 0 1 1 1v14a1 1 0 0 1-1 1H6a1 1 0 0 1-1-1V6a1 1 0 0 1 1-1h2"/><path d="M9 11h6M9 14h6M9 17h4"/></svg>`;
  phoenix.messages.onSend((text, ctx) => {
    if (!settings.splitMessageBox || !ctx.channelId) return;
    const max = Number(settings.maxLength) || 2e3;
    if (len(text) <= max) return;
    if (sending) {
      phoenix.ui.toast("Still sending the last text; try again when it's done");
      return false;
    }
    const chunks = splitText(text, max);
    if (chunks.length === 0) return;
    phoenix.ui.toast(`Too long for one message: sending as ${chunks.length} messages`);
    void send(ctx.channelId, chunks);
    return false;
  });
  phoenix.ui.addComposerButton({
    icon: ICON,
    label: "Paste as text",
    onPress(ctx) {
      void onPress(ctx);
    }
  });
  phoenix.onUnload(() => {
    stopRequested = true;
  });
})();
