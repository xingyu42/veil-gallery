import type { Metadata, Viewport } from "next";
import { Archivo, JetBrains_Mono } from "next/font/google";
import { SpeedInsights } from "@vercel/speed-insights/next";
import { Analytics } from "@vercel/analytics/next";
import Header from "@/components/Header";
import Footer from "@/components/Footer";
import BackToTop from "@/components/BackToTop";
import MobileBottomNav from "@/components/MobileBottomNav";
import { AuthProvider } from "@/components/AuthProvider";
import { InteractionsProvider } from "@/components/InteractionsProvider";
import { ThemeProvider } from "@/components/ThemeProvider";
import ToasterProvider from "@/components/ToasterProvider";
import "./globals.css";

const themeInitScript = `
  (() => {
    const root = document.documentElement;
    let theme = "dark";
    try {
      const stored = localStorage.getItem("veil-theme");
      if (stored === "light" || stored === "dark") {
        theme = stored;
      }
      if (localStorage.getItem("veil-auth-hint") === "1") {
        root.setAttribute("data-auth-hint", "1");
      }
    } catch {
      theme = "dark";
    }
    root.classList.remove("light", "dark");
    root.classList.add(theme);
  })();
`;

const sansFont = Archivo({
  variable: "--font-sans-latin",
  subsets: ["latin"],
});

const monoFont = JetBrains_Mono({
  variable: "--font-mono-latin",
  subsets: ["latin"],
});

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  viewportFit: "cover",
};

export const metadata: Metadata = {
  title: {
    default: "Veil Gallery",
    template: "%s - Veil Gallery",
  },
  description: "高清写真图集目录与连续浏览体验，支持模特、厂牌、期号与标签检索。",
  openGraph: {
    title: "Veil Gallery",
    description: "高清写真图集浏览与检索",
    type: "website",
  },
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html
      lang="zh-CN"
      className={`${sansFont.variable} ${monoFont.variable} dark h-full antialiased`}
      suppressHydrationWarning
    >
      <head>
        <style
          dangerouslySetInnerHTML={{
            __html:
              "html{background:#0f0f10;color-scheme:dark}html.light{background:#ffffff;color-scheme:light}",
          }}
        />
        <script dangerouslySetInnerHTML={{ __html: themeInitScript }} />
      </head>
      <body className="flex min-h-full flex-col bg-background text-foreground">
        <ThemeProvider>
          <AuthProvider>
            <InteractionsProvider>
              <a
                href="#main-content"
                className="sr-only focus:not-sr-only focus:fixed focus:left-3 focus:top-3 focus:z-[100] focus:rounded-full focus:bg-accent focus:px-4 focus:py-2 focus:text-xs focus:font-medium focus:text-accent-foreground"
              >
                跳至主内容
              </a>
              <Header />
              <main id="main-content" className="flex-1">
                {children}
              </main>
              <Footer />
              <BackToTop />
              <MobileBottomNav />
            </InteractionsProvider>
          </AuthProvider>
          <ToasterProvider />
        </ThemeProvider>
        <SpeedInsights />
        <Analytics />
      </body>
    </html>
  );
}
