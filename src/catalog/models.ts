export interface ChatModel {
  key: string;
  title: string;
  api: "chat-openai" | "chat-anthropic";
  kieModel: string;
  path?: string;
  vision: boolean;
}
