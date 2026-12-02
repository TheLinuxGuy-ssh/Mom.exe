declare global {
	interface ImportMetaEnv {
		readonly VITE_SUPABASE_URL?: string;
		readonly VITE_SUPABASE_ANON_KEY?: string;
		readonly VITE_MODEL_ID?: string;
		/** the public half of the server's VAPID key, which a browser needs to subscribe to push */
		readonly VITE_VAPID_PUBLIC_KEY?: string;
	readonly VITE_LLM_TIMING?: string;
	}
}

export {};
