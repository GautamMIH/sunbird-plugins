export default {
   description: "Lists your Discord Quests and accepts and completes them all with one click, from a panel above your account row, /quests, or settings",
   version: "0.3.0",
   author: "GautamMIH",
   enabled: false,
   warning: "Spoofs quest progress through Discord's API as your account. This breaks Discord's Terms of Service and can get quests or the account flagged.",
   // Reading quests and posting progress go through `phoenix.discord`, as the user.
   permissions: ["discord"],
} satisfies Phoenix.Manifest;
