<script lang="ts">
	import { onDestroy, untrack } from 'svelte';
	import Copy from 'lucide-svelte/icons/copy';
	import LoaderCircle from 'lucide-svelte/icons/loader-circle';
	import MessageCircle from 'lucide-svelte/icons/message-circle';
	import Share2 from 'lucide-svelte/icons/share-2';
	import Shuffle from 'lucide-svelte/icons/shuffle';
	import Smartphone from 'lucide-svelte/icons/smartphone';
	import Sparkles from 'lucide-svelte/icons/sparkles';
	import X from 'lucide-svelte/icons/x';
	import { getAuthToken } from '$lib/auth/supabase';
	import { catDate } from '$lib/engine/cat-visit';
	import {
		LANGUAGES,
		MAX_DRAFT_CHARS,
		MAX_NOTE_CHARS,
		RELATIONS,
		loadHomePrefs,
		saveHomePrefs,
		smsUrl,
		whatsappUrl,
		type HomeFacts
	} from '$lib/engine/home-text';
	import { captionFor, draftHomeText } from '$lib/llm/home-text';
	import { createDraftSession, type SessionView } from '$lib/llm/home-text-session';
	import { toast } from '$lib/stores/toast';
	import GooeyToggle from './GooeyToggle.svelte';
	import Modal from './Modal.svelte';

	/**
	 * Text home. Opens on a ready-made message that is already there, and swaps in one the model wrote
	 * a moment later if it can. The student can change any of it, and it is theirs from then on: a draft
	 * that arrives after they have started typing is dropped, never laid over their words.
	 *
	 * What it does and when is decided in `$lib/llm/home-text-session`, where it can be tested with a fake
	 * model; this is the shape of it. Nothing is sent from here and nothing is addressed to anyone: the
	 * message leaves through the student's own messaging app, which is also where they pick who it goes
	 * to, so a name or a number never has to exist in this one. All that is remembered is who it is for
	 * and which language.
	 */
	let {
		open = false,
		onclose,
		facts = {}
	}: {
		open?: boolean;
		onclose: () => void;
		/** good news about today, from the check-in, which the model may mention lightly */
		facts?: HomeFacts;
	} = $props();

	const LANGUAGE_OPTIONS = LANGUAGES.map((l) => ({ value: l.value as string, label: l.label }));

	const session = createDraftSession({
		draft: draftHomeText,
		token: async () => {
			try {
				return await getAuthToken();
			} catch {
				return undefined;
			}
		},
		loadPrefs: () => loadHomePrefs(),
		savePrefs: (prefs) => saveHomePrefs(prefs),
		// the day the ready-made messages are walked from, so the first one is the same all day
		seed: () => catDate(),
		facts: () => facts,
		onChange: (next) => (view = next)
	});

	let view = $state<SessionView>(session.view());
	let panel = $state<HTMLElement | null>(null);
	let area = $state<HTMLTextAreaElement | null>(null);
	let canShare = $state(false);

	const caption = $derived(view.edited ? 'your own words. change anything you like.' : captionFor(view.result, view.writing));
	const empty = $derived(view.text.trim().length === 0);

	function pickLanguage(next: string | null): void {
		// the toggle reports a second tap on the chosen side as "nothing", which here means "stay"
		if (next === 'english' || next === 'hinglish') session.pickLanguage(next);
	}

	async function copy(): Promise<void> {
		try {
			await navigator.clipboard.writeText(view.text);
			toast('copied. paste it wherever you like.');
			return;
		} catch {
			/* no clipboard permission, or an old browser: fall through to selecting it by hand */
		}
		try {
			area?.focus();
			area?.select();
			if (document.execCommand('copy')) {
				toast('copied. paste it wherever you like.');
				return;
			}
		} catch {
			/* nothing more to try */
		}
		toast('could not copy. select the text and copy it yourself.', 'warn');
	}

	async function share(): Promise<void> {
		try {
			await navigator.share({ text: view.text });
		} catch (e) {
			// closing the share sheet is a choice, not a failure
			if (!(e instanceof DOMException && e.name === 'AbortError')) toast('could not share. try copying it.', 'warn');
		}
	}

	let wasOpen = false;
	$effect(() => {
		if (open && !wasOpen) {
			wasOpen = true;
			// reads the saved choices and sets a dozen things; none of that is this effect's business
			untrack(() => {
				canShare = typeof navigator !== 'undefined' && typeof navigator.share === 'function';
				session.begin();
			});
			// the panel, not the box: the keyboard should not pop up over the message before it is read
			queueMicrotask(() => panel?.focus());
		} else if (!open && wasOpen) {
			wasOpen = false;
			session.end();
		}
	});

	onDestroy(() => session.end());
</script>

<Modal {open} {onclose} align="sheet">
	<div
		bind:this={panel}
		class="relative flex max-h-[92dvh] w-full max-w-lg flex-col overflow-hidden border-2 border-ink bg-paper shadow-[8px_8px_0_var(--color-ink)] outline-none sm:rounded-2xl"
		role="dialog"
		aria-modal="true"
		aria-labelledby="home-text-title"
		tabindex="-1"
	>
		<div class="flex items-start justify-between gap-3 border-b-2 border-ink px-5 py-4">
			<div class="min-w-0">
				<h2 id="home-text-title" class="font-display text-2xl uppercase leading-none tracking-tight">text home.</h2>
				<p class="mt-1.5 text-xs font-semibold leading-snug text-mute">
					the first sentence is the hard part. here is one. it is yours to change.
				</p>
			</div>
			<button type="button" class="btn !rounded-full p-2" aria-label="close" onclick={onclose}>
				<X class="h-4 w-4" />
			</button>
		</div>

		<div class="space-y-4 overflow-y-auto px-5 py-4">
			<div class="space-y-2">
				<p class="text-[11px] font-black uppercase tracking-[0.18em] text-brown">who is it for</p>
				<div class="flex flex-wrap gap-2" role="group" aria-label="who is it for">
					{#each RELATIONS as r (r.value)}
						<button
							type="button"
							class="chip cursor-pointer {view.relation === r.value ? '!bg-lime' : ''}"
							aria-pressed={view.relation === r.value}
							onclick={() => session.pickRelation(r.value)}
						>
							{r.label}
						</button>
					{/each}
				</div>
			</div>

			<div class="flex items-center justify-between gap-3">
				<p class="text-[11px] font-black uppercase tracking-[0.18em] text-brown">language</p>
				<div class="w-48 overflow-hidden rounded-full border-2 border-ink bg-paper">
					<GooeyToggle options={LANGUAGE_OPTIONS} value={view.language} onchange={pickLanguage} />
				</div>
			</div>

			<div class="space-y-2">
				<label for="home-text-line" class="text-[11px] font-black uppercase tracking-[0.18em] text-brown">
					anything you want in it? <span class="font-semibold normal-case tracking-normal text-mute">(optional)</span>
				</label>
				<div class="flex gap-2">
					<input
						id="home-text-line"
						class="field min-w-0 flex-1"
						type="text"
						value={view.line}
						oninput={(e) => session.setLine(e.currentTarget.value)}
						maxlength={MAX_NOTE_CHARS}
						placeholder="my exam went well"
						autocomplete="off"
						onkeydown={(e) => {
							if (e.key === 'Enter') {
								e.preventDefault();
								session.useLine();
							}
						}}
					/>
					<button
						type="button"
						class="btn !rounded-xl px-3 text-xs"
						title="write it in"
						aria-label="write it in"
						disabled={view.line.trim().length === 0}
						onclick={() => session.useLine()}
					>
						<Sparkles class="h-4 w-4" />
					</button>
				</div>
			</div>

			<div class="space-y-2">
				<label for="home-text-draft" class="sr-only">your text</label>
				<textarea
					id="home-text-draft"
					bind:this={area}
					class="field min-h-[7.5rem] resize-none text-[15px] font-semibold leading-snug"
					rows="4"
					maxlength={MAX_DRAFT_CHARS}
					value={view.text}
					oninput={(e) => session.typed(e.currentTarget.value)}
				></textarea>
				<div class="flex items-center justify-between gap-3 text-[11px] font-bold text-mute" aria-live="polite">
					<p class="flex min-w-0 items-center gap-1.5">
						{#if view.writing}<LoaderCircle class="h-3.5 w-3.5 shrink-0 animate-spin text-brown" />{/if}
						<span class="truncate">{caption}</span>
					</p>
					<p class="shrink-0 tabular-nums">{view.text.length}/{MAX_DRAFT_CHARS}</p>
				</div>
			</div>

			<div class="flex flex-wrap gap-2.5">
				<button type="button" class="btn !rounded-xl px-4 py-2 text-xs flex items-center gap-1.5" onclick={() => session.another()}>
					<Shuffle class="h-4 w-4" /> another one
				</button>
			</div>

			<div class="space-y-2 border-t-2 border-dashed border-ink/25 pt-4">
				<p class="text-[11px] font-black uppercase tracking-[0.18em] text-brown">send it</p>
				<div class="flex flex-wrap gap-2.5">
					<a
						class="btn !rounded-xl !bg-lime px-4 py-2 text-xs flex items-center gap-1.5 {empty ? 'pointer-events-none opacity-50' : ''}"
						href={empty ? undefined : whatsappUrl(view.text)}
						target="_blank"
						rel="noopener noreferrer"
						aria-disabled={empty}
					>
						<MessageCircle class="h-4 w-4" /> whatsapp
					</a>
					<a
						class="btn !rounded-xl px-4 py-2 text-xs flex items-center gap-1.5 {empty ? 'pointer-events-none opacity-50' : ''}"
						href={empty ? undefined : smsUrl(view.text)}
						aria-disabled={empty}
					>
						<Smartphone class="h-4 w-4" /> sms
					</a>
					{#if canShare}
						<button type="button" class="btn !rounded-xl px-4 py-2 text-xs flex items-center gap-1.5" disabled={empty} onclick={() => void share()}>
							<Share2 class="h-4 w-4" /> share
						</button>
					{/if}
					<button type="button" class="btn !rounded-xl px-4 py-2 text-xs flex items-center gap-1.5" disabled={empty} onclick={() => void copy()}>
						<Copy class="h-4 w-4" /> copy
					</button>
				</div>
				<p class="text-[11px] font-semibold leading-snug text-mute">
					you pick who it goes to in your own messaging app. no names or numbers are kept here, only who it is for and the
					language.
				</p>
			</div>
		</div>
	</div>
</Modal>
