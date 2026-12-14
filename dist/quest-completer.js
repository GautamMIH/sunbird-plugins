// @description Completes your enrolled Discord Quests (video and activity quests) from a panel above your account row, /quests, or settings
// @version 0.2.0
// @author GautamMIH
// @permissions discord
// @enabled false
// @warning Spoofs quest progress through Discord's API as your account. This breaks Discord's Terms of Service and can get quests or the account flagged.
(() => {
  // plugins/quest-completer/src/index.ts
  var VIDEO_TASKS = ["WATCH_VIDEO", "WATCH_VIDEO_ON_MOBILE"];
  var SUPPORTED_TASKS = ["WATCH_VIDEO", "WATCH_VIDEO_ON_MOBILE", "PLAY_ON_DESKTOP", "STREAM_ON_DESKTOP", "PLAY_ACTIVITY"];
  var settings = phoenix.settings.define({
    showPanel: {
      type: "switch",
      title: "Show quest panel",
      description: "A panel above your account row with Complete and Stop buttons and a progress bar (Desktop).",
      default: true,
      onChange() {
        drawPanel();
      }
    },
    videoSpeed: {
      type: "number",
      title: "Video step (seconds)",
      description: "Seconds of video reported per request. The original script used 7; higher values are more likely to be rejected.",
      default: 7
    },
    tryDesktopPlay: {
      type: "switch",
      title: 'Try "play on desktop" quests (experimental)',
      description: "Sends heartbeats for play quests without a running game. May not be accepted from Phoenix.",
      default: false
    },
    start: {
      type: "button",
      title: "Complete quests now",
      onPress() {
        void run();
      }
    },
    stop: {
      type: "button",
      title: "Stop",
      onPress() {
        stop();
      }
    }
  });
  var running = false;
  var stopRequested = false;
  var pendingCount = null;
  var current = null;
  var lastStatus = null;
  var panel = null;
  var clock = (seconds) => {
    const s = Math.max(0, Math.round(seconds));
    return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
  };
  function panelContent() {
    if (!settings.showPanel) return null;
    if (running && current) {
      return {
        title: current.name,
        subtitle: `Quest ${current.index} of ${current.total}${stopRequested ? " \xB7 stopping…" : ""}`,
        progress: {
          value: current.needed > 0 ? Math.min(1, current.done / current.needed) : 0,
          start: clock(current.done),
          end: clock(current.needed)
        },
        buttons: [{ label: "Stop", onPress: stop }]
      };
    }
    if (running) {
      return { title: "Quests", subtitle: "Loading your quests…", buttons: [{ label: "Stop", onPress: stop }] };
    }
    const count = pendingCount === null ? "Not checked yet" : pendingCount === 0 ? "No quests to complete" : `${pendingCount} to complete`;
    return {
      title: "Quests",
      subtitle: lastStatus ? `${count} \xB7 ${lastStatus}` : count,
      buttons: [
        { label: "Complete", onPress: () => void run() },
        { label: "Refresh", onPress: () => void refreshCount() }
      ]
    };
  }
  function drawPanel() {
    const content = panelContent();
    if (panel) {
      panel.update(content);
    } else if (content) {
      try {
        panel = phoenix.ui.addUserPanel(content);
      } catch (err) {
        phoenix.log.warn(`quest-completer: couldn't add the panel: ${err}`);
      }
    }
  }
  function report(done, needed) {
    if (!current) return;
    current.done = done;
    current.needed = needed;
    drawPanel();
  }
  phoenix.onUnload(() => {
    stopRequested = true;
    panel?.();
    panel = null;
  });
  function say(text) {
    phoenix.log.info(`quest-completer: ${text}`);
    try {
      phoenix.ui.toast(text);
    } catch {
    }
  }
  function stop() {
    if (!running) return;
    stopRequested = true;
    say("Stopping after the current request.");
    drawPanel();
  }
  function tasksOf(quest) {
    return (quest.config.task_config ?? quest.config.task_config_v2)?.tasks ?? {};
  }
  function taskNameOf(quest) {
    const tasks = tasksOf(quest);
    return SUPPORTED_TASKS.find((name) => tasks[name] != null);
  }
  async function fetchQuests() {
    const res = await phoenix.discord.get("/quests/@me");
    if (!res.ok) throw new Error(`GET /quests/@me returned ${res.status}`);
    const body = res.json();
    const all = Array.isArray(body) ? body : body.quests ?? [];
    const now = Date.now();
    return all.filter(
      (q) => q.user_status?.enrolled_at && !q.user_status?.completed_at && new Date(q.config.expires_at).getTime() > now && taskNameOf(q) != null
    );
  }
  async function refreshCount() {
    if (running) return;
    try {
      pendingCount = (await fetchQuests()).length;
      lastStatus = null;
    } catch (err) {
      lastStatus = "couldn't load quests";
      phoenix.log.warn(`quest-completer: ${err}`);
    }
    drawPanel();
  }
  async function completeVideo(quest, taskName, secondsNeeded) {
    const speed = Math.max(1, Math.round(settings.videoSpeed));
    let secondsDone = quest.user_status?.progress?.[taskName]?.value ?? 0;
    let completed = false;
    report(secondsDone, secondsNeeded);
    while (!stopRequested) {
      const remaining = Math.min(speed, secondsNeeded - secondsDone);
      await phoenix.sleep(Math.max(0, remaining) * 1e3);
      const timestamp = secondsDone + speed;
      const res = await phoenix.discord.post(`/quests/${quest.id}/video-progress`, {
        timestamp: Math.min(secondsNeeded, timestamp + Math.random())
      });
      if (!res.ok) throw new Error(`video-progress returned ${res.status}: ${res.text()}`);
      completed = res.json().completed_at != null;
      secondsDone = Math.min(secondsNeeded, timestamp);
      report(secondsDone, secondsNeeded);
      if (timestamp >= secondsNeeded) break;
    }
    if (stopRequested) return;
    if (!completed) {
      await phoenix.discord.post(`/quests/${quest.id}/video-progress`, { timestamp: secondsNeeded });
    }
  }
  async function activityChannelId() {
    const res = await phoenix.discord.get("/users/@me/channels");
    if (!res.ok) return void 0;
    const channels = res.json();
    return Array.isArray(channels) ? channels[0]?.id : void 0;
  }
  async function heartbeatUntilDone(quest, taskName, secondsNeeded, body, intervalMs) {
    report(quest.user_status?.progress?.[taskName]?.value ?? 0, secondsNeeded);
    while (!stopRequested) {
      const res = await phoenix.discord.post(`/quests/${quest.id}/heartbeat`, { ...body, terminal: false });
      if (!res.ok) throw new Error(`heartbeat returned ${res.status}: ${res.text()}`);
      const progress = Math.floor(
        res.json().progress?.[taskName]?.value ?? 0
      );
      phoenix.log.info(`quest-completer: ${quest.config.messages.quest_name} ${progress}/${secondsNeeded}`);
      report(progress, secondsNeeded);
      if (progress >= secondsNeeded) {
        await phoenix.discord.post(`/quests/${quest.id}/heartbeat`, { ...body, terminal: true });
        return;
      }
      await phoenix.sleep(intervalMs);
    }
  }
  async function completeQuest(quest) {
    const questName = quest.config.messages.quest_name;
    const taskName = taskNameOf(quest);
    const taskData = tasksOf(quest)[taskName];
    const secondsNeeded = taskData.target;
    const applicationId = quest.config.application?.id ?? taskData.applications?.[0]?.id;
    const secondsDone = quest.user_status?.progress?.[taskName]?.value ?? 0;
    const minutesLeft = Math.ceil((secondsNeeded - secondsDone) / 60);
    if (VIDEO_TASKS.includes(taskName)) {
      say(`Spoofing video for ${questName}.`);
      await completeVideo(quest, taskName, secondsNeeded);
      return true;
    }
    if (taskName === "PLAY_ACTIVITY") {
      const channelId = await activityChannelId();
      if (!channelId) {
        say(`Skipping ${questName}: you need at least one DM for activity quests.`);
        return false;
      }
      say(`Completing activity quest ${questName}, about ${minutesLeft} min.`);
      await heartbeatUntilDone(quest, taskName, secondsNeeded, { stream_key: `call:${channelId}:1` }, 2e4);
      return true;
    }
    if (taskName === "PLAY_ON_DESKTOP") {
      if (!settings.tryDesktopPlay || !applicationId) {
        say(`Skipping ${questName}: play-on-desktop quests are off (see the experimental setting).`);
        return false;
      }
      say(`Trying play quest ${questName}, about ${minutesLeft} min.`);
      await heartbeatUntilDone(quest, taskName, secondsNeeded, { application_id: applicationId }, 6e4);
      return true;
    }
    say(`Skipping ${questName}: stream quests can't be spoofed from a Phoenix plugin.`);
    return false;
  }
  async function run() {
    if (running) {
      say("Already running.");
      return;
    }
    running = true;
    stopRequested = false;
    current = null;
    lastStatus = null;
    drawPanel();
    let done = 0;
    try {
      const quests = await fetchQuests();
      pendingCount = quests.length;
      if (quests.length === 0) {
        say("You don't have any uncompleted quests!");
        return;
      }
      for (const [i, quest] of quests.entries()) {
        if (stopRequested) break;
        const name = quest.config.messages.quest_name;
        current = { name, index: i + 1, total: quests.length, done: 0, needed: 0 };
        drawPanel();
        try {
          if (await completeQuest(quest) && !stopRequested) {
            done++;
            say(`Quest completed: ${name}`);
          }
        } catch (err) {
          phoenix.log.warn(`quest-completer: ${name} failed: ${err}`);
          say(`${name} failed, moving on.`);
        }
      }
      if (stopRequested) say("Stopped.");
    } catch (err) {
      phoenix.log.error(`quest-completer: ${err}`);
      say(`Couldn't load quests: ${err}`);
      lastStatus = "couldn't load quests";
    } finally {
      const status = lastStatus ?? (stopRequested ? "stopped" : `${done} completed`);
      running = false;
      current = null;
      stopRequested = false;
      await refreshCount();
      lastStatus = status;
      drawPanel();
    }
  }
  phoenix.commands.register({
    name: "quests",
    description: "Complete your enrolled quests (/quests stop to stop)",
    execute(args, ctx) {
      if (args.trim() === "stop") {
        stop();
        ctx.reply("Stopping after the current request.");
        return;
      }
      ctx.reply("Working through your enrolled quests. Progress shows in the quest panel and as toasts.");
      void run();
    }
  });
  drawPanel();
  void (async () => {
    for (let attempt = 0; attempt < 5 && pendingCount === null && !running; attempt++) {
      await phoenix.sleep(5e3 + attempt * 5e3);
      await refreshCount();
    }
  })();
})();
