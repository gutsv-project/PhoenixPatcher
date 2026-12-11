<script lang="ts">
    import type { Snippet } from "svelte";

    interface Props {
        title: string;
        description?: string;
        status?: string;
        filled?: boolean;
        children: Snippet;
    }

    let { title, description, status, filled = false, children }: Props = $props();
</script>

<details class:filled>
    <summary>
        <span class="title">{title}</span>
        {#if description}
            <small>{description}</small>
        {/if}
        {#if status}
            <small aria-live="polite">{status}</small>
        {/if}
    </summary>
    <div class="content">
        {@render children()}
    </div>
</details>

<style>
    details {
        overflow-wrap: anywhere;
        border: 1px solid var(--border);
        border-radius: 0.5rem;
    }

    summary {
        padding: 0.75rem;
        border-radius: inherit;
        font-weight: 600;
        cursor: pointer;
    }

    summary small {
        margin-inline-start: 0.5rem;
        color: var(--muted);
        font-weight: 400;
    }

    .content {
        display: grid;
        gap: 0.75rem;
        padding: 0.75rem;
        font-size: 0.875rem;
        line-height: 1.5;
    }

    .filled {
        border: 0;
        border-radius: 0.75rem;
        background: light-dark(#efedf5, #202128);
    }

    .filled summary {
        display: grid;
        grid-template-columns: 1fr auto;
        align-content: center;
        column-gap: 1rem;
        padding: 1rem clamp(1rem, 3vw, 1.5rem);
        border-radius: inherit;
        cursor: pointer;
        list-style: none;
    }

    .filled summary::-webkit-details-marker {
        display: none;
    }

    .filled summary::after {
        content: "";
        grid-column: 2;
        grid-row: 1 / 3;
        align-self: center;
        width: 0.5rem;
        height: 0.5rem;
        border: solid var(--muted);
        border-width: 0 2px 2px 0;
        transform: rotate(45deg);
    }

    .filled[open] > summary::after {
        transform: rotate(225deg);
    }

    .filled .title {
        font-size: 1.375rem;
        line-height: 1.75rem;
        font-weight: 400;
    }

    .filled small {
        grid-column: 1;
        margin: 0;
        font-size: 0.875rem;
        line-height: 1.25rem;
    }

    .filled .content {
        padding: 0.75rem clamp(1rem, 3vw, 1.5rem) 1.5rem;
        line-height: 1.25rem;
    }

    .filled summary:hover {
        background: color-mix(in srgb, currentColor 8%, transparent);
    }
</style>
