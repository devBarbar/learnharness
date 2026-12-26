import { SidebarToggle } from "@/components/sidebar";
import { UsagePage } from "@/components/usage-page";

export default function Page() {
	return <UsagePage sidebar={<SidebarToggle />} />;
}
