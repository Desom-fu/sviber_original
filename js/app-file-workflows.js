import { i18n } from "./i18n.js";
import { CommandRegistry } from "./commands.js";
import { DialogManager, MenuBar, ToastManager, Toolbar, TooltipManager } from "./ui.js";
import { ChartModel, DIFFICULTY_COLORS, EVENT_TYPES, connectSelectedTipPointChain, createEvent } from "./core/chart-model.js";
import { History } from "./core/history.js";
import { Rational } from "./core/rational.js";
import { TimingMap } from "./core/timing.js";
import { CHART_BOUNDS, applyTransform, clampPointToChartBounds, findNearestSnapPoint, invertTransform, isPointWithinChartBounds, multiplyTransforms, penCommandsFromNodes, resolveAttachedPosition, sampleSnappee, transformAngle } from "./core/geometry.js";
import { AudioPlayer } from "../audio/player.js";
import { collectHitSchedule, collectHoldReleaseSchedule } from "../audio/scheduler.js";
import { TimelineView } from "../render/timeline.js";
import { StageView } from "../render/stage.js";
import { AutosaveManager, FileManager } from "./platform.js";
import { HistoryPanel, InspectorPanel, SnappeesPanel } from "./panels.js";
import { MOVABLE_TYPES, DURATION_TYPES, PATTERN_TYPES, SNAPPEE_COLORS, loadPreferences, storePreferences, deepClone, formatTime, formatBeat, evaluateExpression, selected, allowsOutOfBounds, pointAllowed, attachedMoveAllowed, attachedNotesStayWithinBounds, mutateSnappeeWithinBounds, constrainPastedEvent, difficultyColor, eventTypeLabel, localizedErrorMessage, localizedImportWarning, metadataFields, applyPresetDifficultyColor } from "./app-helpers.js";

export const withFileWorkflows = Base => class extends Base {
	async confirmUnsaved() {
		if (!this.dirty) return true;
		const result = await this.dialogs.open({
			titleKey: "dialog.unsaved",
			messageKey: "dialog.unsavedMessage",
			buttons: [
				{ id: "save", labelKey: "dialog.save", primary: true, value: "save", validate: false },
				{ id: "discard", labelKey: "dialog.dontSave", value: "discard", validate: false },
				{ id: "cancel", labelKey: "dialog.cancel", cancel: true, value: "cancel", validate: false },
			],
		});
		if (result?.value === "save") return Boolean(await this.saveChart());
		return result?.value === "discard";
	}

	async newChart() {
		this.exitModes();
		if (!await this.confirmUnsaved()) return;
		const defaults = ChartModel.createDefault();
		const values = await this.dialogs.form({
			titleKey: "dialog.newChart",
			values: {
				...defaults.metadata,
				title: "New chart", artist: "", charter: this.lastCharter(),
				difficultyName: "Master", difficultyColor: DIFFICULTY_COLORS.master,
				difficulty: "12", difficultySup: "", offset: 0, initialBpm: 120,
			},
			fields: metadataFields(),
			onChange: applyPresetDifficultyColor,
		});
		if (!values) return;
		this.rememberCharter(values.charter);
		values.difficultyColor = difficultyColor(values.difficultyName, values.difficultyColor);
		this.model = ChartModel.createDefault({
			metadata: values,
			timing: { offset: values.offset, initialBpm: values.initialBpm, bpmChanges: [] },
			editor: { allowOutOfBounds: this.preferences.allowOutOfBounds },
		});
		this.history.reset(this.model.snapshot(), i18n.t("history.initial"));
		this.files.clearChartTarget();
		await this.clearRuntimeMedia();
		this.savedSignature = null;
		this.updateDirty();
		this.refresh();
	}

	async showChartProperties(newChart = false) {
		const values = await this.dialogs.form({
			titleKey: newChart ? "dialog.newChart" : "dialog.chartProperties",
			values: {
				...this.model.metadata,
				offset: this.model.timing.offset,
				initialBpm: this.model.timing.initialBpm,
			},
			fields: metadataFields(),
			onChange: applyPresetDifficultyColor,
		});
		if (!values) return null;
		this.rememberCharter(values.charter);
		this.commit(i18n.t("dialog.chartProperties"), model => {
			model.metadata = {
				title: values.title,
				artist: values.artist,
				charter: values.charter,
				difficultyName: values.difficultyName,
				difficultyColor: difficultyColor(values.difficultyName, values.difficultyColor),
				difficulty: String(values.difficulty),
				difficultySup: values.difficultySup,
			};
			model.timing.setOffset(values.offset);
			model.timing.setInitialBpm(values.initialBpm);
		});
		return values;
	}

	lastCharter() {
		try { return localStorage.getItem(LAST_CHARTER_KEY) || ""; } catch { return ""; }
	}

	rememberCharter(value) {
		try { localStorage.setItem(LAST_CHARTER_KEY, String(value || "")); } catch { /* Storage may be unavailable. */ }
	}

	async showPreferences() {
		const values = await this.dialogs.form({
			titleKey: "dialog.preferences",
			values: this.preferences,
			fields: [
				{ id: "noteSpeed", type: "number", labelKey: "field.noteSpeed", positive: true, min: 0.01, step: "any" },
				{ id: "allowOutOfBounds", type: "checkbox", labelKey: "field.allowOutOfBounds" },
			],
		});
		if (!values) return null;
		this.preferences = storePreferences(values);
		this.model.editor.allowOutOfBounds = this.preferences.allowOutOfBounds;
		this.history.transformStates(state => {
			state.editor.allowOutOfBounds = this.preferences.allowOutOfBounds;
			return state;
		});
		this.refresh();
		return this.preferences;
	}

	async requestImportOptions(document) {
		if (document?.sviber) return {};
		const values = await this.dialogs.form({
			titleKey: "dialog.importTiming",
			values: { offset: 0, initialBpm: 120, largestDenominator: 192, bpmChanges: [] },
			fields: [
				{ id: "offset", type: "number", labelKey: "field.offset", step: "any" },
				{ id: "initialBpm", type: "number", labelKey: "field.initialBpm", positive: true, min: 0.001, step: "any" },
				{ id: "largestDenominator", type: "integer", labelKey: "field.largestDenominator", positive: true, min: 1 },
				{
					id: "bpmChanges", type: "array", labelKey: "field.bpmChanges", stacked: true,
					newItem: { time: [0, 0, 1], bpm: 120 },
					fields: [
						{ id: "time", type: "rational", labelKey: "field.beat" },
						{ id: "bpm", type: "number", labelKey: "field.bpm", positive: true, min: 0.001, step: "any" },
					],
				},
			],
		});
		if (!values) return null;
		return {
			offset: values.offset,
			initialBpm: values.initialBpm,
			bpmChanges: values.bpmChanges.map(change => ({ time: Rational.from(change.time).toJSON(), bpm: Number(change.bpm) })),
			largestDenominator: values.largestDenominator,
		};
	}

	async clearRuntimeMedia() {
		await this.audio.unload();
		this.files.clearCurrentAssets();
		if (this.backgroundUrl) URL.revokeObjectURL(this.backgroundUrl);
		this.backgroundUrl = null;
		this.stage.setBackground(null);
	}

	async decodeBackground(file) {
		if (this.backgroundUrl) URL.revokeObjectURL(this.backgroundUrl);
		this.backgroundUrl = URL.createObjectURL(file);
		const image = new Image();
		await new Promise((resolve, reject) => {
			image.onload = resolve;
			image.onerror = () => reject(new Error("Unable to decode the selected image."));
			image.src = this.backgroundUrl;
		});
		this.stage.setBackground(image);
		return image;
	}

	async syncMediaFromModel() {
		const musicReference = String(this.model.music || "");
		if (musicReference !== this.files.musicReference) {
			await this.audio.unload();
			this.files.musicFile = null;
			this.files.musicReference = "";
			if (musicReference) {
				try {
					const file = await this.files.fileForAsset(musicReference, "music");
					if (file) {
						await this.audio.load(file);
						this.files.rememberAsset(musicReference, file, "music");
					}
				} catch (error) {
					console.warn("Unable to restore music", error);
					this.toast.error("toast.musicRestoreFailed", { message: localizedErrorMessage(error) });
				}
			}
		}

		const imageReference = String(this.model.image || "");
		if (imageReference !== this.files.imageReference) {
			if (this.backgroundUrl) URL.revokeObjectURL(this.backgroundUrl);
			this.backgroundUrl = null;
			this.stage.setBackground(null);
			this.files.imageFile = null;
			this.files.imageReference = "";
			if (imageReference) {
				try {
					const file = await this.files.fileForAsset(imageReference, "image");
					if (file) {
						await this.decodeBackground(file);
						this.files.rememberAsset(imageReference, file, "image");
					}
				} catch (error) {
					console.warn("Unable to restore background", error);
					this.toast.error("toast.backgroundRestoreFailed", { message: localizedErrorMessage(error) });
				}
			}
		}
		this.refresh();
	}

	queueMediaSync() {
		this.mediaSync = this.mediaSync.catch(() => {}).then(() => this.syncMediaFromModel());
		return this.mediaSync;
	}

	async openFile(file) {
		if (!file || !await this.confirmUnsaved()) return;
		try {
			const parsed = await this.files.parseFile(file);
			if (!parsed) return;
			const options = await this.requestImportOptions(parsed.document);
			if (options == null) return;
			this.model = ChartModel.import(parsed.document, options);
			this.model.editor.allowOutOfBounds = this.preferences.allowOutOfBounds;
			this.files.adoptChartSource(parsed);
			await this.clearRuntimeMedia();
			if (parsed.fromLevel) {
				this.model.music = "";
				this.model.image = "";
				if (parsed.musicFile) await this.loadMusic(parsed.musicFile, false);
				if (parsed.imageFile) await this.loadBackground(parsed.imageFile, false);
			} else if (this.files.supportsLocalPaths) {
				await this.syncMediaFromModel();
			}
			this.history.reset(this.model.snapshot(), i18n.t("history.initial"));
			this.markSaved();
			this.toast.show("toast.opened");
			if (this.model.importWarnings.length) {
				this.toast.show(this.model.importWarnings.map(localizedImportWarning).join("\n"), {}, { raw: true, duration: 6500 });
			}
			this.refresh();
		} catch (error) {
			console.error(error);
			this.toast.error("toast.openFailed", { message: localizedErrorMessage(error) });
		}
	}

	async loadMusic(file, record = true, options = {}) {
		if (!file) return;
		try {
			await this.audio.load(file);
			const reference = String(options.reference || this.files.assetReference(file));
			this.files.rememberAsset(reference, file, "music");
			this.model.music = reference;
			this.model.editor.visibleRangeBeginning = Math.min(0, this.model.timing.offset);
			this.model.editor.visibleRangeEnd = Math.min(this.audio.duration, this.model.editor.visibleRangeBeginning + 10);
			if (record) {
				this.history.record(this.model.snapshot(), i18n.t("file.setMusic"));
				this.updateDirty();
			}
			this.toast.show("toast.musicLoaded");
			this.refresh();
		} catch (error) {
			console.error(error);
			this.toast.error("toast.musicLoadFailed", { message: localizedErrorMessage(error) });
		}
	}

	async loadBackground(file, record = true, options = {}) {
		if (!file) return;
		try {
			await this.decodeBackground(file);
			const reference = String(options.reference || this.files.assetReference(file));
			this.files.rememberAsset(reference, file, "image");
			this.model.image = reference;
			if (record) {
				this.history.record(this.model.snapshot(), i18n.t("file.setBackground"));
				this.updateDirty();
			}
			this.toast.show("toast.backgroundLoaded");
			this.refresh();
		} catch (error) {
			console.error(error);
			this.toast.error("toast.backgroundLoadFailed", { message: localizedErrorMessage(error) });
		}
	}

	async saveChart() {
		try {
			if (this.freeTransform) this.finishFreeTransform();
			const filename = await this.files.saveChart(this.model);
			if (!filename) return null;
			this.markSaved();
			this.history.markCurrent("save");
			this.autosave.markManualSave();
			this.toast.show("toast.saved");
			this.refresh();
			return filename;
		} catch (error) {
			this.toast.error("toast.saveFailed", { message: localizedErrorMessage(error) });
			return null;
		}
	}

	async saveLevel() {
		try {
			if (this.freeTransform) this.finishFreeTransform();
			const filename = await this.files.saveLevel(this.model);
			if (filename) this.toast.show("toast.saved");
			return filename;
		} catch (error) {
			this.toast.error("toast.saveFailed", { message: localizedErrorMessage(error) });
			return null;
		}
	}

	async importClipboard() {
		try {
			const text = await navigator.clipboard.readText();
			const document = JSON.parse(text);
			if (!await this.confirmUnsaved()) return;
			const options = await this.requestImportOptions(document);
			if (options == null) return;
			this.model = ChartModel.import(document, options);
			this.model.editor.allowOutOfBounds = this.preferences.allowOutOfBounds;
			this.history.reset(this.model.snapshot(), i18n.t("history.initial"));
			this.files.clearChartTarget();
			await this.clearRuntimeMedia();
			if (this.files.supportsLocalPaths) await this.syncMediaFromModel();
			this.savedSignature = "";
			this.updateDirty();
			this.toast.show("toast.pasted");
			this.refresh();
		} catch (error) {
			this.toast.error("toast.clipboardFailed", { message: localizedErrorMessage(error) });
		}
	}

	async exportClipboard() {
		try {
			await this.files.exportClipboard(this.model);
			this.toast.show("toast.copied");
		} catch (error) {
			this.toast.error("toast.clipboardFailed", { message: localizedErrorMessage(error) });
		}
	}

	async copyEvents() {
		const chosen = selected(this.model);
		if (!chosen.length) return;
		const minimumBeat = chosen.map(event => Rational.from(event.time)).reduce((left, right) => left.compare(right) <= 0 ? left : right);
		const channelIndices = chosen.map(event => this.model.channels.findIndex(channel => channel.id === event.channel));
		const minimumChannel = Math.min(...channelIndices);
		const snappeeIds = new Set(chosen.flatMap(event => [event.snappee, event.tipPointSpawnSnappee]).filter(value => value != null));
		const events = chosen.map(event => {
			const copy = deepClone(event);
			copy.beat = Rational.from(event.time).sub(minimumBeat).toJSON();
			copy.channel = this.model.channels.findIndex(channel => channel.id === event.channel) - minimumChannel;
			delete copy.time;
			return copy;
		});
		this.internalClipboard = {
			version: 1,
			events,
			snappees: this.model.snappees.filter(snappee => snappeeIds.has(snappee.id)).map(deepClone),
		};
		try { await navigator.clipboard.writeText(JSON.stringify(events)); } catch { /* Internal clipboard remains available. */ }
	}

	async cutEvents() {
		await this.copyEvents();
		this.deleteSelected();
	}

	async pasteEvents(duplicateSnappees) {
		const internalData = this.internalClipboard;
		let data = internalData;
		try {
			const parsed = JSON.parse(await navigator.clipboard.readText());
			if (Array.isArray(parsed)) {
				const matchesInternal = internalData?.version === 1 && Array.isArray(internalData.events)
					&& JSON.stringify(parsed) === JSON.stringify(internalData.events);
				data = matchesInternal ? internalData : { version: 1, events: parsed, snappees: [] };
			}
			else if (parsed?.version === 1 && Array.isArray(parsed.events)) data = parsed;
		} catch { /* Use internal clipboard. */ }
		if (!data?.events?.length) return;
		this.commit(i18n.t("toast.pasted"), model => {
			const snappeeMap = new Map();
			if (duplicateSnappees) {
				const names = new Set(model.snappees.map(snappee => snappee.name));
				const referencedSnappees = new Set(data.events
					.flatMap(event => [event.snappee, event.tipPointSpawnSnappee])
					.filter(value => value != null));
				const sourceSnappees = data.snappees?.length
					? data.snappees
					: model.snappees.filter(snappee => referencedSnappees.has(snappee.id));
				const duplicateName = base => {
					let suffix = 2;
					let name = `${base} ${suffix}`;
					while (names.has(name)) name = `${base} ${++suffix}`;
					names.add(name);
					return name;
				};
				for (const snappee of sourceSnappees) {
					const copy = model.addSnappee({ ...deepClone(snappee), id: null, selected: false, name: duplicateName(snappee.name) });
					snappeeMap.set(snappee.id, copy.id);
				}
			}
			for (const event of model.events) event.selected = false;
			const currentChannel = model.channels.findIndex(channel => channel.id === model.editor.currentChannel);
			const channelOffset = event => Math.max(0, Math.round(Number(event.channelOffset ?? event.channel) || 0));
			const maximumOffset = Math.max(...data.events.map(channelOffset));
			while (currentChannel + maximumOffset >= model.channels.length) model.addChannel(model.channels.length);
			model.editor.currentChannel = model.channels[currentChannel].id;
			for (const source of data.events) {
				const copy = deepClone(source);
				copy.id = null;
				copy.time = this.currentBeat().add(copy.beat ?? copy.time ?? 0).toJSON();
				copy.channel = model.channels[currentChannel + channelOffset(copy)].id;
				copy.selected = true;
				delete copy.beat;
				delete copy.channelOffset;
				if (duplicateSnappees && snappeeMap.has(copy.snappee)) copy.snappee = snappeeMap.get(copy.snappee);
				if (duplicateSnappees && snappeeMap.has(copy.tipPointSpawnSnappee)) copy.tipPointSpawnSnappee = snappeeMap.get(copy.tipPointSpawnSnappee);
				const pasted = model.addEvent(copy);
				constrainPastedEvent(model, pasted);
			}
		});
	}

};
