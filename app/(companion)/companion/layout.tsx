import type { Metadata, Viewport } from "next";
import { JetBrains_Mono, Source_Sans_3 } from "next/font/google";
import "../../globals.css";

// Same fonts as the desktop shell.
const ui = JetBrains_Mono({ subsets: ["latin"], variable: "--font-jetbrains" });
const prose = Source_Sans_3({ subsets: ["latin"], variable: "--font-sans3" });

/** The iPad companion's own root layout: none of the desktop shell
 *  (sidebar, server events, activity dock) — the iPad only reaches the
 *  companion API (proxy.ts). */
export const metadata: Metadata = {
	title: "LearnHarness Notebook",
	appleWebApp: { capable: true, title: "Notebook", statusBarStyle: "black-translucent" },
};

export const viewport: Viewport = {
	width: "device-width",
	initialScale: 1,
	maximumScale: 1,
	userScalable: false,
	viewportFit: "cover",
	themeColor: "#141414",
};

export default function CompanionLayout({ children }: { children: React.ReactNode }) {
	return (
		// The iPad app marks this element before React starts (see book.module.css).
		<html lang="en" className={`dark ${ui.variable} ${prose.variable}`} suppressHydrationWarning>
			<body className="min-h-dvh overscroll-none bg-background text-foreground antialiased">{children}</body>
		</html>
	);
}
