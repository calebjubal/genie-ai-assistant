/** What every page shares: the title, the icon, the styles and how it fits a phone. */
import type { Viewport } from "next";
import type { ReactNode } from "react";
import "./style.css";

export const metadata = {
  title: "Twiggy Genie",
  description: "Order food by saying what you feel like, in the chat or from any AI assistant over MCP",
  icons: "/map/lamp.svg",
};

// The keyboard of a phone makes the page shorter instead of covering the message box, and
// "cover" lets the page keep clear of the notch and the home bar by itself.
export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  viewportFit: "cover",
  interactiveWidget: "resizes-content",
  themeColor: "#0a4d2c",
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
