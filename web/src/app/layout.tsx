import type { ReactNode } from "react";
import "./style.css";

export const metadata = { title: "Twiggy Genie", description: "Order food by saying what you feel like, in the chat or from any AI assistant over MCP" };

export default function RootLayout({ children }: { children: ReactNode }) {
  return <html lang="en"><body>{children}</body></html>;
}
