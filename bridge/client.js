window.__ModuleLoader__.load({
	id: "@stepfun/dsh-peli-bridge",
	factory(require) {
		const POLL_MS = 500;

		/**
		 * Poll the authenticated one-shot navigation slot and hand it to the
		 * official session navigation service. The Host clears the slot when a
		 * page reads it, so only one surface navigates per request.
		 */
		function installNavigation(ctx) {
			const workspace = ctx.get("uiWorkspace");
			if (workspace === undefined) return;
			let stopped = false;
			let timer;
			const tick = async () => {
				if (stopped) return;
				try {
					const response = await fetch("/peli/pending", { headers: { accept: "application/json" } });
					if (response.ok) {
						const body = await response.json();
						if (body && typeof body.sessionId === "string" && body.sessionId.length > 0) {
							workspace.openSession(body.sessionId);
						}
					}
				} catch {
					// A failed poll is a transient transport condition: the next tick retries.
				}
				if (!stopped) timer = setTimeout(tick, POLL_MS);
			};
			timer = setTimeout(tick, POLL_MS);
			ctx.effect(() => () => {
				stopped = true;
				clearTimeout(timer);
			}, "peli-bridge: navigation polling");
		}

		return {
			inject: ["uiWorkspace"],
			apply(ctx) {
				installNavigation(ctx);
			},
		};
	},
});
