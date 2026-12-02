<script lang="ts">
	/**
	 * An on/off switch, for settings that are exactly that. The segmented control used elsewhere
	 * (`GooeyToggle`) picks one of several; this answers a yes or no, and says which it currently is
	 * with more than colour: the knob is on the right when it is on.
	 *
	 * The whole row is the button, so the words are as easy to hit as the track, which matters on a
	 * phone, and the label and hint are what a screen reader announces rather than the bare "switch".
	 */
	let {
		checked = false,
		onchange,
		label,
		hint,
		disabled = false
	}: {
		checked?: boolean;
		onchange: (next: boolean) => void;
		label: string;
		hint?: string;
		disabled?: boolean;
	} = $props();

	const uid = $props.id();
</script>

<button
	type="button"
	role="switch"
	aria-checked={checked}
	aria-labelledby="{uid}-label"
	aria-describedby={hint ? `${uid}-hint` : undefined}
	{disabled}
	class="group flex w-full items-start gap-3 rounded-xl text-left outline-none focus-visible:outline-3 focus-visible:outline-offset-4 focus-visible:outline-orange disabled:cursor-not-allowed disabled:opacity-50"
	onclick={() => onchange(!checked)}
>
	<span
		class="relative mt-0.5 h-7 w-12 shrink-0 rounded-full border-[3px] border-ink transition-colors duration-200
			{checked ? 'bg-lime' : 'bg-paper'}"
		aria-hidden="true"
	>
		<span
			class="absolute top-1/2 left-0.5 h-4 w-4 -translate-y-1/2 rounded-full bg-ink transition-transform duration-200
				{checked ? 'translate-x-[1.375rem]' : 'translate-x-0'}"
		></span>
	</span>
	<span class="min-w-0 space-y-0.5">
		<span id="{uid}-label" class="block text-sm font-extrabold leading-snug">{label}</span>
		{#if hint}
			<span id="{uid}-hint" class="block text-[11px] font-semibold leading-relaxed text-mute">{hint}</span>
		{/if}
	</span>
</button>
