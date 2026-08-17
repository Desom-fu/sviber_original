import { ChartModel } from "./core/chart-model.js";

const AUTOSAVE_INDEX_KEY = "sviber.autosaves";
const MANUAL_SAVE_KEY = "sviber.manualSaveTime";
const AUTOSAVE_PREFIX = "sviber.autosave.";

const MIME_TYPES = Object.freeze({
	mp3: "audio/mpeg", ogg: "audio/ogg", wav: "audio/wav", flac: "audio/flac",
	m4a: "audio/mp4", aac: "audio/aac", opus: "audio/ogg", webm: "audio/webm",
	wma: "audio/x-ms-wma", aiff: "audio/aiff", aif: "audio/aiff", caf: "audio/x-caf",
	qoa: "audio/qoa", amr: "audio/amr",
	png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", webp: "image/webp",
	gif: "image/gif", avif: "image/avif", bmp: "image/bmp", svg: "image/svg+xml",
});

function extension(name) {
	return String(name).split(".").pop()?.toLowerCase() || "";
}

function sanitizeFilename(name, fallback = "chart") {
	const result = String(name || fallback).replace(/[<>:"/\\|?*\u0000-\u001f]/g, "_").trim();
	return result || fallback;
}

function download(blob, filename) {
	const url = URL.createObjectURL(blob);
	const anchor = document.createElement("a");
	anchor.href = url;
	anchor.download = filename;
	anchor.hidden = true;
	document.body.append(anchor);
	anchor.click();
	anchor.remove();
	setTimeout(() => URL.revokeObjectURL(url), 30_000);
}

async function writeHandle(handle, blob) {
	const writable = await handle.createWritable();
	await writable.write(blob);
	await writable.close();
}

function nwModules() {
	if (!globalThis.nw) return null;
	const candidate = typeof globalThis.nw.require === "function"
		? globalThis.nw.require.bind(globalThis.nw)
		: typeof globalThis.require === "function" ? globalThis.require : null;
	if (!candidate) return null;
	try {
		return { fs: candidate("fs"), path: candidate("path") };
	} catch {
		return null;
	}
}

async function writeLocalFile(filesystem, pathname, blob) {
	const bytes = new Uint8Array(await blob.arrayBuffer());
	await filesystem.promises.writeFile(pathname, bytes);
}

function pickNwSavePath(suggestedName, accept) {
	if (!globalThis.document?.body) return Promise.resolve(null);
	return new Promise(resolve => {
		const input = document.createElement("input");
		input.type = "file";
		input.accept = accept;
		input.className = "visually-hidden";
		input.setAttribute("nwsaveas", suggestedName);
		let settled = false;
		const selectedPath = () => input.files?.[0]?.path || input.value || "";
		const finish = value => {
			if (settled) return;
			settled = true;
			window.removeEventListener("focus", onFocus);
			input.remove();
			resolve(value && !String(value).includes("fakepath") ? String(value) : null);
		};
		const onFocus = () => setTimeout(() => finish(selectedPath()), 250);
		input.addEventListener("change", () => finish(selectedPath()), { once: true });
		input.addEventListener("cancel", () => finish(null), { once: true });
		window.addEventListener("focus", onFocus, { once: true });
		document.body.append(input);
		input.click();
	});
}

export class FileManager {
	constructor(options = {}) {
		this.dialogs = options.dialogs;
		this.toast = options.toast;
		this.i18n = options.i18n;
		this.fileHandle = null;
		this.chartFilename = "";
		this.chartPath = "";
		this.musicFile = null;
		this.imageFile = null;
		this.musicReference = "";
		this.imageReference = "";
		this.assetFiles = new Map();
	}

	get supportsLocalPaths() {
		return Boolean(nwModules());
	}

	clearChartTarget() {
		this.fileHandle = null;
		this.chartFilename = "";
		this.chartPath = "";
	}

	adoptChartSource(source) {
		this.fileHandle = source?.fileHandle || null;
		this.chartFilename = String(source?.chartFilename || "");
		this.chartPath = String(source?.chartPath || "");
	}

	clearCurrentAssets() {
		this.musicFile = null;
		this.imageFile = null;
		this.musicReference = "";
		this.imageReference = "";
	}

	localPathFor(file) {
		const modules = nwModules();
		const pathname = file?.path || file?.sviberPath;
		return modules && pathname ? modules.path.resolve(String(pathname)) : "";
	}

	assetReference(file) {
		return this.localPathFor(file) || String(file?.name || "");
	}

	rememberAsset(reference, file, kind) {
		const key = String(reference || this.assetReference(file));
		if (!key || !file) return "";
		this.assetFiles.set(key, file);
		const localPath = this.localPathFor(file);
		if (localPath) this.assetFiles.set(localPath, file);
		if (kind === "music") {
			this.musicFile = file;
			this.musicReference = key;
		}
		if (kind === "image") {
			this.imageFile = file;
			this.imageReference = key;
		}
		return key;
	}

	resolveAssetPath(reference) {
		const modules = nwModules();
		if (!modules || !reference) return "";
		const value = String(reference);
		if (modules.path.isAbsolute(value)) return modules.path.normalize(value);
		if (this.chartPath) return modules.path.resolve(modules.path.dirname(this.chartPath), value);
		return modules.path.resolve(value);
	}

	async fileForAsset(reference, kind) {
		const key = String(reference || "");
		if (!key) return null;
		if (this.assetFiles.has(key)) return this.assetFiles.get(key);
		const modules = nwModules();
		const pathname = this.resolveAssetPath(key);
		if (!modules || !pathname) return null;
		const bytes = await modules.fs.promises.readFile(pathname);
		const name = modules.path.basename(pathname);
		const type = MIME_TYPES[extension(name)] || (kind === "music" ? "audio/*" : "image/*");
		const file = typeof File === "function"
			? new File([bytes], name, { type })
			: Object.assign(new Blob([bytes], { type }), { name });
		try {
			Object.defineProperty(file, "sviberPath", { value: pathname, configurable: true });
		} catch {
			file.sviberPath = pathname;
		}
		this.assetFiles.set(key, file);
		this.assetFiles.set(pathname, file);
		return file;
	}

	async parseFile(file, importOptions = null) {
		if (!file) return null;
		const fileExtension = extension(file.name);
		if (fileExtension === "ssc") {
			const parsed = await this.#parseLevel(file, importOptions);
			return parsed ? { ...parsed, chartPath: "", fromLevel: true } : null;
		}
		const document = JSON.parse(await file.text());
		return {
			document,
			musicFile: null,
			imageFile: null,
			chartFilename: file.name,
			chartPath: this.localPathFor(file),
			fromLevel: false,
		};
	}

	async #parseLevel(file, importOptions) {
		await globalThis.sviberDependenciesReady;
		if (!globalThis.JSZip) throw new Error("JSZip is unavailable.");
		const archive = await JSZip.loadAsync(file);
		const files = Object.values(archive.files).filter(entry => !entry.dir);
		const chartFiles = files.filter(entry => extension(entry.name) === "json");
		const musicFiles = files.filter(entry => ["mp3", "ogg", "wav", "flac", "m4a", "aac", "opus", "webm", "wma", "aiff", "aif", "caf", "qoa", "amr"].includes(extension(entry.name)));
		const imageFiles = files.filter(entry => ["png", "jpg", "jpeg", "webp", "gif", "avif", "bmp", "svg"].includes(extension(entry.name)));
		if (!chartFiles.length) throw new Error("The level file does not contain a JSON chart.");
		let choice = {
			chart: chartFiles[0].name,
			music: musicFiles[0]?.name || "",
			image: imageFiles[0]?.name || "",
		};
		if (this.dialogs) {
			const values = await this.dialogs.form({
				titleKey: "dialog.openLevel",
				values: choice,
				fields: [
					{ id: "chart", type: "select", labelKey: "field.chartFile", required: true,
						options: chartFiles.map(entry => ({ value: entry.name, label: entry.name })) },
					{ id: "music", type: "select", labelKey: "field.musicFile",
						options: [{ value: "", label: "-" }, ...musicFiles.map(entry => ({ value: entry.name, label: entry.name }))] },
					{ id: "image", type: "select", labelKey: "field.imageFile",
						options: [{ value: "", label: "-" }, ...imageFiles.map(entry => ({ value: entry.name, label: entry.name }))] },
				],
			});
			if (!values) return null;
			choice = values;
		}
		const chartEntry = archive.file(choice.chart);
		if (!chartEntry) throw new Error("The selected chart was not found in the level file.");
		const document = JSON.parse(await chartEntry.async("text"));
		const makeFile = async (name, type) => {
			if (!name) return null;
			const entry = archive.file(name);
			if (!entry) return null;
			return new File([await entry.async("blob")], name.split("/").pop(), { type });
		};
		return {
			document,
			musicFile: await makeFile(choice.music, `audio/${extension(choice.music)}`),
			imageFile: await makeFile(choice.image, `image/${extension(choice.image)}`),
			chartFilename: choice.chart.split("/").pop(),
			importOptions,
		};
	}

	async saveChart(model, options = {}) {
		const filename = `${sanitizeFilename(model.metadata.title)}-${sanitizeFilename(model.metadata.difficultyName)}.json`;
		const blob = new Blob([model.serialize(2)], { type: "application/json" });
		const modules = nwModules();
		if (!options.saveAs && modules && this.chartPath) {
			await writeLocalFile(modules.fs, this.chartPath, blob);
			return this.chartPath;
		}
		if (!options.saveAs && this.fileHandle) {
			await writeHandle(this.fileHandle, blob);
			return this.fileHandle.name;
		}
		if (modules) {
			const pathname = await pickNwSavePath(filename, ".json,application/json");
			if (!pathname) return null;
			await writeLocalFile(modules.fs, pathname, blob);
			this.fileHandle = null;
			this.chartPath = modules.path.resolve(pathname);
			this.chartFilename = modules.path.basename(pathname);
			return this.chartPath;
		}
		if (globalThis.showSaveFilePicker) {
			try {
				this.fileHandle = await showSaveFilePicker({
					suggestedName: filename,
					types: [{ description: "sviber chart", accept: { "application/json": [".json"] } }],
				});
				await writeHandle(this.fileHandle, blob);
				return this.fileHandle.name;
			} catch (error) {
				if (error.name === "AbortError") return null;
				throw error;
			}
		}
		download(blob, filename);
		return filename;
	}

	async saveLevel(model) {
		await globalThis.sviberDependenciesReady;
		if (!globalThis.JSZip) throw new Error("JSZip is unavailable.");
		const zip = new JSZip();
		const stem = `${sanitizeFilename(model.metadata.title)}-${sanitizeFilename(model.metadata.difficultyName)}`;
		zip.file(`${stem}.json`, model.serialize(2));
		if (this.musicFile) zip.file(this.musicFile.name, this.musicFile);
		if (this.imageFile) zip.file(this.imageFile.name, this.imageFile);
		const blob = await zip.generateAsync({
			type: "blob",
			compression: "DEFLATE",
			compressionOptions: { level: 6 },
			platform: "UNIX",
		});
		const filename = `${stem}.ssc`;
		const modules = nwModules();
		if (modules) {
			const pathname = await pickNwSavePath(filename, ".ssc,application/zip");
			if (!pathname) return null;
			await writeLocalFile(modules.fs, pathname, blob);
			return pathname;
		}
		if (globalThis.showSaveFilePicker) {
			try {
				const handle = await showSaveFilePicker({
					suggestedName: filename,
					types: [{ description: "Sunniesnow level", accept: { "application/zip": [".ssc"] } }],
				});
				await writeHandle(handle, blob);
				return filename;
			} catch (error) {
				if (error.name === "AbortError") return null;
				throw error;
			}
		}
		download(blob, filename);
		return filename;
	}

	async importClipboard(importOptions = {}) {
		if (!navigator.clipboard?.readText) throw new Error("Clipboard access is unavailable.");
		const text = await navigator.clipboard.readText();
		return ChartModel.import(text, importOptions);
	}

	async exportClipboard(model) {
		const text = model.serialize(2);
		if (navigator.clipboard?.writeText) {
			await navigator.clipboard.writeText(text);
			return;
		}
		const textarea = document.createElement("textarea");
		textarea.value = text;
		textarea.className = "visually-hidden";
		document.body.append(textarea);
		textarea.select();
		document.execCommand("copy");
		textarea.remove();
	}
}

export class AutosaveManager {
	constructor(options = {}) {
		this.storage = options.storage || globalThis.localStorage;
		this.interval = options.interval || 60_000;
		this.maxEntries = options.maxEntries ?? Infinity;
		this.timer = 0;
	}

	get index() {
		try {
			const parsed = JSON.parse(this.storage.getItem(AUTOSAVE_INDEX_KEY) || "[]");
			return Array.isArray(parsed) ? parsed.filter(value => Number.isFinite(value)) : [];
		} catch {
			return [];
		}
	}

	set index(value) {
		this.storage.setItem(AUTOSAVE_INDEX_KEY, JSON.stringify(value));
	}

	start(callback) {
		this.stop();
		this.timer = setInterval(callback, this.interval);
	}

	stop() {
		clearInterval(this.timer);
		this.timer = 0;
	}

	save(model) {
		let entries = this.index;
		let timestamp = Date.now();
		while (entries.includes(timestamp)) timestamp += 1;
		const key = `${AUTOSAVE_PREFIX}${timestamp}`;
		const value = model instanceof ChartModel ? model.serialize(0) : JSON.stringify(model);
		const removeOldest = () => {
			const oldest = entries.shift();
			if (oldest != null) this.storage.removeItem(`${AUTOSAVE_PREFIX}${oldest}`);
			return oldest;
		};
		while (true) {
			try {
				this.storage.setItem(key, value);
				break;
			} catch (error) {
				if (!entries.length) throw error;
				removeOldest();
			}
		}
		entries.push(timestamp);
		while (Number.isFinite(this.maxEntries) && entries.length > this.maxEntries) {
			removeOldest();
		}
		while (true) {
			try {
				this.index = entries;
				break;
			} catch (error) {
				const oldestIndex = entries.findIndex(entry => entry !== timestamp);
				if (oldestIndex < 0) {
					if (entries.includes(timestamp)) this.storage.removeItem(key);
					throw error;
				}
				const [oldest] = entries.splice(oldestIndex, 1);
				this.storage.removeItem(`${AUTOSAVE_PREFIX}${oldest}`);
			}
		}
		return timestamp;
	}

	markManualSave() {
		this.storage.setItem(MANUAL_SAVE_KEY, String(Date.now()));
	}

	latestRecoverable() {
		return this.recoverable().at(0) || null;
	}

	recoverable() {
		const manualSave = Number(this.storage.getItem(MANUAL_SAVE_KEY) || 0);
		const result = [];
		for (const timestamp of this.index.filter(value => value > manualSave).toSorted((left, right) => right - left)) {
			try {
				const value = this.storage.getItem(`${AUTOSAVE_PREFIX}${timestamp}`);
				if (value) result.push({ timestamp, model: ChartModel.import(value) });
			} catch {
				// Keep other valid recovery entries available.
			}
		}
		return result;
	}
}

export { download, sanitizeFilename };
