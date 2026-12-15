import type { Metadata, Viewport } from "next";
import "./globals.css";

const URL = "https://curbstreets.clocknumbers.com";

export const metadata: Metadata = {
  metadataBase: new globalThis.URL(URL),
  title: "Curbstreets",
  description: "Point your phone at traffic. Every car gets a tag: make, model, year and what it's worth.",
  manifest: "/manifest.webmanifest",
  alternates: { canonical: URL },
  icons: { icon: "/img/icon-192.png", apple: "/img/icon-180.png" },
  appleWebApp: { capable: true, title: "Curbstreets", statusBarStyle: "black-translucent" },
  openGraph: {
    type: "website", siteName: "Curbstreets", title: "Curbstreets", url: URL,
    description: "Point it at traffic. Every car gets its price.",
    images: [{ url: `${URL}/img/og.png`, width: 1200, height: 630, alt: "Curbstreets: a car with a price tag over it" }],
  },
  twitter: { card: "summary_large_image" },
};

export const viewport: Viewport = { width: "device-width", initialScale: 1, viewportFit: "cover", themeColor: "#0b0f14" };

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
