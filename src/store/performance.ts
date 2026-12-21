import fs from "node:fs";
import path from "node:path";
import { PATHS } from "../../config.ts";
import { goalLibrary, type GoalLibrary } from "../core/performance.ts";
import { writeFileAtomicSync } from "./atomic-write.ts";

const file = path.join(/* turbopackIgnore: true */ PATHS.data, "performance-goals.json");
export const performanceStore = {
	read(): GoalLibrary {
		try {
			return goalLibrary.parse(JSON.parse(fs.readFileSync(file, "utf8")));
		} catch (error) {
			if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
			return { version: 1, revision: "00000000-0000-4000-8000-000000000000", goals: [] };
		}
	},
	write(state: GoalLibrary) {
		fs.mkdirSync(PATHS.data, { recursive: true });
		writeFileAtomicSync(file, JSON.stringify(goalLibrary.parse(state)), { mode: 0o600 });
	},
};
