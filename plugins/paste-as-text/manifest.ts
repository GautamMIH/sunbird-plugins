export default {
   description: "Sends long text as normal messages instead of a message.txt file, split to fit Discord's limit (Desktop)",
   version: "1.1.0",
   author: "GautamMIH",
   // `messages` to catch long messages from the message box, `discord` to send them as you.
   permissions: ["messages", "discord"],
} satisfies Phoenix.Manifest;
