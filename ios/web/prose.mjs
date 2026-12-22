import { markdown } from "./markdown.mjs";

const root = document.querySelector("main");
const measure = () => window.webkit.messageHandlers.height.postMessage(Math.ceil(root.getBoundingClientRect().height));
new ResizeObserver(measure).observe(root);

// Keep unchanged transcript nodes when a new message arrives.
window.render = (entries, size) => {
	document.documentElement.style.fontSize = size + "px";
	entries.forEach(({ role, text, image, speechKey }, index) => {
		const old = root.children[index];
		if (old?.source === text && old.figure === image && old.className === role && old.speechKey === speechKey) return;
		const section = document.createElement("section");
		section.className = role;
		section.source = text;
		section.figure = image;
		if (role === "figure" && /^data:image\/(png|jpeg);base64,/.test(image)) {
			const img = document.createElement("img");
			img.src = image;
			img.alt = text || "Lesson figure";
			section.append(img);
		}
		if (!["assistant", "user", "prompt", "detail", "card", "figure"].includes(role)) {
			const label = document.createElement("header");
			label.textContent = role;
			section.append(label);
		}
		const body = document.createElement("div");
		body.innerHTML = markdown(text);
		section.append(body);
		section.speechKey = speechKey;
		if (role === "assistant" && speechKey && window.webkit.messageHandlers.listen) {
			const button = document.createElement("button");
			button.className = "listen";
			button.type = "button";
			button.textContent = "Listen";
			button.setAttribute("aria-label", "Listen to tutor reply");
			button.addEventListener("click", event => {
				if (event.isTrusted) window.webkit.messageHandlers.listen.postMessage(speechKey);
			});
			section.append(button);
		}
		if (old) old.replaceWith(section);
		else root.append(section);
	});
	while (root.children.length > entries.length) root.lastChild.remove();
	measure();
	document.fonts.ready.then(measure);
};
