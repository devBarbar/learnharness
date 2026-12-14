import { markdown } from "./markdown.mjs";

const root = document.querySelector("main");
const measure = () => window.webkit.messageHandlers.height.postMessage(Math.ceil(root.getBoundingClientRect().height));
new ResizeObserver(measure).observe(root);

// Keep unchanged transcript nodes when a new message arrives.
window.render = (entries, size) => {
	document.documentElement.style.fontSize = size + "px";
	entries.forEach(({ role, text }, index) => {
		const old = root.children[index];
		if (old?.source === text && old.className === role) return;
		const section = document.createElement("section");
		section.className = role;
		section.source = text;
		if (!["assistant", "user", "prompt", "detail", "card"].includes(role)) {
			const label = document.createElement("header");
			label.textContent = role;
			section.append(label);
		}
		const body = document.createElement("div");
		body.innerHTML = markdown(text);
		section.append(body);
		if (old) old.replaceWith(section);
		else root.append(section);
	});
	while (root.children.length > entries.length) root.lastChild.remove();
	measure();
	document.fonts.ready.then(measure);
};
