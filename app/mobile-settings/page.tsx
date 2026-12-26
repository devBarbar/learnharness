"use client";
import { useEffect } from "react";
import { InteractionLayersProvider } from "@/components/interaction-layers";
import { UsagePage } from "@/components/usage-page";
import { PluginWidgets } from "@/components/plugins";
import { SettingsDialogProvider, useSettingsDialog } from "@/components/settings/settings-dialog";

function OpenSettings() {
	const { open } = useSettingsDialog();
	useEffect(() => { open(); }, [open]);
	return <main className="grid h-dvh place-content-center">
		<button className="rounded-lg border p-4" onClick={() => open()}>Open Settings</button>
	</main>;
}

export default function MobileSettings() {
	return <InteractionLayersProvider>
		<SettingsDialogProvider usage={<UsagePage embedded />}>
			<OpenSettings />
			<PluginWidgets />
		</SettingsDialogProvider>
	</InteractionLayersProvider>;
}
