import { connection } from "next/server";
import { readThemeBoot } from "@/src/server";
import { ServerEventsProvider } from "@/components/server-events";
import { PluginsProvider } from "@/components/plugins";
import { AppearanceProvider } from "@/components/settings/appearance";
import "../globals.css";
import "./settings.css";

export default async function MobileSettingsLayout({ children }: { children: React.ReactNode }) {
	await connection();
	const { appearance, theme, vars } = readThemeBoot();
	return <html lang="en" className={`mobile-settings ${theme.mode}`} style={vars as React.CSSProperties} suppressHydrationWarning>
		<body>
			<ServerEventsProvider>
				<PluginsProvider>
					<AppearanceProvider initialAppearance={appearance} initialTheme={theme}>
						{children}
					</AppearanceProvider>
				</PluginsProvider>
			</ServerEventsProvider>
		</body>
	</html>;
}
