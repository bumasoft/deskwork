/**
 * DeskWork extension for the pi coding agent.
 * Loaded with: pi --mode rpc --no-extensions -e <this file>
 *
 * Registers two tools the DeskWork server understands natively:
 *  - ask_user:    blocks on ctx.ui.select()/input(); in RPC mode pi emits an
 *                 extension_ui_request and waits for our extension_ui_response,
 *                 which DeskWork relays to the browser as a question card.
 *  - review_assumptions: hands a list of assumptions to the desk and waits for the
 *                 human's verdict on each, polled from /api/assumptions. The modal
 *                 is DeskWork's; this tool only opens the review and waits on it.
 *  - update_plan: the assistant's live task list + status headline. The server
 *                 reads the args off tool_execution_start and drives the
 *                 clipboard UI, so execute() only has to acknowledge.
 *
 * Deliberately import-free (plain JSON schemas) so jiti loads it anywhere.
 *
 * It also holds the one rule that has to stand even when nobody is watching a terminal: while
 * Computer Use is switched off in Settings, a call that reaches for the computer-use driver is
 * blocked here, before it runs. See the guard at the bottom of this file.
 */

export default function deskwork(pi) {
	pi.registerTool({
		name: "ask_user",
		label: "Ask",
		description:
			"Ask the human one question and wait for their answer. Use whenever a decision is genuinely theirs " +
			"(ambiguous requirement, a choice between meaningfully different approaches, anything destructive). " +
			"Offer 2-5 short options when the answer space is bounded; omit options for free-form answers. " +
			"Ask one question at a time.",
		parameters: {
			type: "object",
			properties: {
				question: { type: "string", description: "The question, phrased plainly." },
				options: {
					type: "array",
					items: { type: "string" },
					description: "Optional 2-5 short answer options. Add an 'Something else' style escape is NOT needed; the UI always allows typing a custom answer.",
				},
				why: { type: "string", description: "Optional one-line context on why you're asking." },
			},
			required: ["question"],
			additionalProperties: false,
		},
		executionMode: "sequential",
		async execute(_toolCallId, params, _signal, _onUpdate, ctx) {
			const opts =
				Array.isArray(params.options) && params.options.length
					? params.options.slice(0, 8).map((o) => String(o))
					: null;
			const title = params.why ? `${params.question}\n(${params.why})` : params.question;
			const answer = opts
				? await ctx.ui.select(title, opts)
				: await ctx.ui.input(title, "Type your answer…");
			if (answer === undefined || answer === null) {
				return {
					content: [
						{
							type: "text",
							text: "(The human dismissed the question without answering. Proceed with your best judgment and state the assumption you made.)",
						},
					],
					details: {},
				};
			}
			return { content: [{ type: "text", text: `The human answered: ${answer}` }], details: {} };
		},
	});

	/* ---------------- the assumption review ----------------
	   *Check the assumptions* is the desk's opt-in gate between "I have read the desk" and "I have
	   started building": the assistant lists what it is about to take for granted, the human confirms
	   or corrects each one in a modal, and the corrections come back here as instructions.

	   The blocking half is the whole trick. pi has no dialog that can carry a list of rows with notes,
	   so the review is not drawn by pi at all: the tool hands the list to the DeskWork server, which
	   puts it in front of the human, and then waits here by polling until the review is no longer
	   `open`. The turn is held for exactly as long as the human takes — the same bargain ask_user makes
	   — and stepping the turn back ends the wait, because the server expires the review.

	   The gate lives on the server, not here: `/api/assumptions/open` answers `{ok:false, off:true}`
	   when this turn did not ask for a review, and the tool says so and does not try again. That keeps
	   the tool honest on the turns nobody opted in to, which is most of them. The wording of the answer
	   comes back from the server too (server/assumptions.js), so the modal, the ledger and this text
	   are one voice and not three paraphrases. */
	pi.registerTool({
		name: "review_assumptions",
		label: "Assumptions",
		description:
			"Put the assumptions you are about to build on in front of the human and WAIT for their verdict on " +
			"each one (confirmed, or corrected with a note). Use it only when the summoning asks you to check " +
			"your assumptions — the desk's brief says so, and the tool refuses otherwise. Call it once per turn, " +
			"after surveying and before starting the work, with every assumption you would otherwise have to " +
			"guess; if a new one turns up later, call it again with only the new ones (kind \"new\").",
		parameters: {
			type: "object",
			properties: {
				items: {
					type: "array",
					description:
						"Every assumption you are about to depend on, each one a sentence the human can judge as true or false. " +
						"List them all in this one call (up to 12); do not ask one at a time.",
					items: {
						type: "object",
						properties: {
							assumption: { type: "string", description: "The assumption itself, phrased plainly." },
							why: { type: "string", description: "Optional: what you would do differently if it were wrong, or where it came from." },
						},
						required: ["assumption"],
						additionalProperties: false,
					},
				},
				kind: {
					type: "string",
					enum: ["first", "new"],
					description: "\"first\" for the review at the start of the turn (default), \"new\" for assumptions that turned up later. Never re-list one already reviewed.",
				},
			},
			required: ["items"],
			additionalProperties: false,
		},
		executionMode: "sequential",
		async execute(_toolCallId, params, signal, _onUpdate, ctx) {
			const api = process.env.DESKWORK_API;
			const desk = process.env.DESKWORK_DESK;
			const token = process.env.DESKWORK_API_TOKEN;
			const text = (t) => ({ content: [{ type: "text", text: t }], details: {} });
			if (!api || !desk) return text("(this desk did not hand the tool a server — carry on, and state your assumptions in your memo.)");
			const items = (Array.isArray(params?.items) ? params.items : [])
				.map((it) => (typeof it === "string" ? { assumption: it } : it || {}))
				.filter((it) => String(it.assumption || "").trim());
			if (!items.length) return text("(no assumptions were listed — there is nothing to review. Carry on.)");
			const q = `?ws=${encodeURIComponent(desk)}`;
			let opened = null;
			try {
				const r = await fetch(`${api}/api/assumptions/open${q}`, {
					method: "POST",
					headers: { "content-type": "application/json", ...(token ? { "x-deskwork-token": token } : {}) },
					body: JSON.stringify({ items, kind: params?.kind === "new" ? "new" : "first" }),
					signal,
				});
				opened = await r.json();
			} catch (e) {
				return text(`(the desk could not open a review: ${e?.message || e}. Carry on, and state your assumptions in your memo.)`);
			}
			if (!opened?.ok) {
				return text(
					"(The human did not ask to check assumptions on this turn — nothing was shown, and nothing is waiting. " +
						"Carry on with your best judgment and state your assumptions in your memo. Do not call this tool again on this turn.)",
				);
			}
			const id = opened.review?.id;
			if (!id) return text("(the desk opened a review but did not name it — carry on, and state your assumptions in your memo.)");
			if (ctx?.ui?.notify) ctx.ui.notify(`Waiting for the human to check ${items.length} assumption${items.length === 1 ? "" : "s"}…`, "info");
			// The wait. Polling keeps it simple and survives a server restart mid-review: a missed poll is
			// just a missed poll, where a held connection would be a hang. 30 minutes is not a deadline the
			// human is told about — it is only there so a review nobody ever answers cannot leave a turn
			// blocked forever with no way back.
			const deadline = Date.now() + 30 * 60 * 1000;
			for (;;) {
				if (signal?.aborted) return text("(The human stepped back before reviewing. Stop where you are.)");
				await new Promise((r) => setTimeout(r, 700));
				if (Date.now() > deadline)
					return text("(No answer came to the review. Carry on with your best judgment, and state every assumption you kept in your reply and your memo.)");
				let read = null;
				try {
					const r = await fetch(`${api}/api/assumptions/${encodeURIComponent(id)}${q}`, {
						signal,
						headers: token ? { "x-deskwork-token": token } : {},
					});
					if (!r.ok) continue;
					read = await r.json();
				} catch (e) {
					if (signal?.aborted) return text("(The human stepped back before reviewing. Stop where you are.)");
					continue; // the server blinked: the review is still on disk, so keep waiting
				}
				const review = read?.review;
				if (!review || review.status === "open") continue;
				return text(read.answer || "(the review is settled — carry on.)");
			}
		},
	});

	pi.registerTool({
		name: "update_plan",
		label: "Plan",
		description:
			"Post or update your visible plan on the clipboard. Call it whenever the plan or your current " +
			"status changes. Always send the COMPLETE item list (previous items included), with exactly one " +
			"item 'active' while working. 'status' is a short headline of what you are doing right now.",
		parameters: {
			type: "object",
			properties: {
				status: { type: "string", description: "One-line headline, e.g. 'reading the spec files'." },
				items: {
					type: "array",
					items: {
						type: "object",
						properties: {
							label: { type: "string", description: "Short task label." },
							status: { type: "string", enum: ["pending", "active", "done"], description: "Task state." },
						},
						required: ["label", "status"],
						additionalProperties: false,
					},
					description: "The complete task list.",
				},
			},
			required: ["items"],
			additionalProperties: false,
		},
		async execute(_toolCallId, params) {
			const done = (params.items || []).filter((i) => i.status === "done").length;
			return {
				content: [{ type: "text", text: `Plan pinned to the clipboard (${done}/${params.items.length} done).` }],
				details: {},
			};
		},
	});

	/* ---------------- the Team: subagents Waka employs ----------------
	   Registered ONLY when this desk has a team on (DESKWORK_TEAM=on, set at spawn from the desk's
	   toggle). A desk without a team is seated with none of these and no clause — the guarantee in the
	   spec's §3 is that "off" means the feature does not exist for that assistant, not that it is
	   merely unused. Each tool forwards to the token-gated local API the same way review_assumptions
	   does; the token is the one this desk was handed at spawn (DESKWORK_API_TOKEN). */
	const TEAM_ON = process.env.DESKWORK_TEAM === "on";
	if (TEAM_ON) {
		const api = process.env.DESKWORK_API;
		const desk = process.env.DESKWORK_DESK;
		const token = process.env.DESKWORK_API_TOKEN;
		const txt = (t: string) => ({ content: [{ type: "text", text: t }], details: {} });
		const teamCall = async (route: string, body?: any, query?: Record<string, string>, signal?: AbortSignal) => {
			if (!api || !desk) return { error: "this desk did not hand the tools a server — carry on" };
			const url = new URL(`${api}${route}`);
			url.searchParams.set("ws", desk);
			for (const [k, v] of Object.entries(query || {})) if (v != null) url.searchParams.set(k, String(v));
			let r: Response;
			try {
				r = await fetch(url, {
					method: body === undefined ? "GET" : "POST",
					headers: {
						...(body === undefined ? {} : { "content-type": "application/json" }),
						...(token ? { "x-deskwork-token": token } : {}),
					},
					body: body === undefined ? undefined : JSON.stringify(body),
					signal,
				});
			} catch (e: any) {
				return { error: `the desk could not be reached: ${e?.message || e}` };
			}
			const j = await r.json().catch(() => ({}));
			if (!r.ok) return { error: j.error || `HTTP ${r.status}` };
			return j;
		};

		pi.registerTool({
			name: "team_list",
			label: "Teams",
			description:
				"List the team library (every team, its roles and their responsibilities) and this desk's current team assignment. " +
				"Use it before defining or changing a team, and to see which team is at the desk.",
			parameters: { type: "object", properties: {}, additionalProperties: false },
			async execute(_id, _params, _signal, _onUpdate) {
				const lib = await teamCall("/api/teams");
				const assignment = await teamCall("/api/team/desk");
				if (lib.error) return txt(`(could not read the team library: ${lib.error})`);
				if (assignment.error) return txt(`(could not read this desk's assignment: ${assignment.error})`);
				const teams = (lib.teams || [])
					.map((t: any) => {
						const roles = Array.isArray(t.roles) ? t.roles : [];
						const head = `- ${t.id} — ${t.name}${t.description ? `: ${t.description}` : ""} (${roles.length} role${roles.length === 1 ? "" : "s"})`;
						const lines = roles.map((r: any) => `    • ${r.id} — ${r.name}${r.responsibilities ? `: ${r.responsibilities}` : ""}`);
						return [head, ...lines].join("\n");
					})
					.join("\n") || "(the library is empty)";
				const a = assignment.team || {};
				const at = !a.enabled
					? "this desk has the team switch OFF — no team tools or clause exist for it until the human turns it on"
					: a.id
						? `this desk has the team "${a.id}" at its disposal`
						: "this desk has the team switch ON but no team yet — interview the human and team_save to define the first one; it will be placed here automatically";
				return txt(`Team library:\n${teams}\n\n${at}.`);
			},
		});

		pi.registerTool({
			name: "team_save",
			label: "Save team",
			description:
				"Create or update a whole team in the library (validated server-side). Use it to record the result of the team interview: " +
				"each role needs an id (slug), name, prompt, and optionally responsibilities, a model override (provider/modelId) and a thinking override (low|medium|high). " +
				"Interview the human role by role before saving; this replaces the team with the same id. " +
				"If this desk has the team switch on but no team yet, the team you save is placed at this desk automatically, ready to spawn from.",
			parameters: {
				type: "object",
				properties: {
					team: {
						type: "object",
						description: "The whole team: { id, name, description, roles: [{ id, name, responsibilities, prompt, model, thinking }] }.",
					},
				},
				required: ["team"],
				additionalProperties: false,
			},
			async execute(_id, params, signal) {
				const r = await teamCall("/api/teams/save", { team: params?.team, assign: true }, undefined, signal);
				if (r.error) return txt(`(the team was not saved: ${r.error})`);
				const placed = r.assigned ? " It is now at this desk — you can spawn from its roles." : "";
				return txt(`Saved the team "${r.team?.name}" (${r.team?.id}) with ${r.team?.roles?.length || 0} role(s).${placed}`);
			},
		});

		pi.registerTool({
			name: "team_delete",
			label: "Delete team",
			description: "Delete a team from the library. Any desk that had it assigned is turned off. Confirm with the human before deleting.",
			parameters: {
				type: "object",
				properties: { teamId: { type: "string", description: "The team's id." } },
				required: ["teamId"],
				additionalProperties: false,
			},
			async execute(_id, params, signal) {
				const r = await teamCall("/api/teams/delete", { id: params?.teamId }, undefined, signal);
				if (r.error) return txt(`(the team was not deleted: ${r.error})`);
				return txt(`Deleted the team "${params?.teamId}".`);
			},
		});

		pi.registerTool({
			name: "team_spawn",
			label: "Spawn subagent",
			description:
				"Employ a subagent from this desk's team to carry out a task. It runs in the background with a fresh, independent context; " +
				"when it finishes or fails you are woken with its report. Choose the working folder: 'desk' (the desk workspace), 'sandbox' (a private per-run folder), " +
				"or an absolute path to a folder it should work in. Set worktree:true when the task should happen in an isolated git worktree — a dedicated branch " +
				"cut from the repo's current HEAD, which the subagent creates itself and reports back with the branch and path. Use a worktree for parallel or risky " +
				"work on the same repo; leave it off for small changes that should land on the current branch. Spawning costs real tokens.",
			parameters: {
				type: "object",
				properties: {
					roleId: { type: "string", description: "Which role of this desk's team to employ." },
					task: { type: "string", description: "The task, phrased so it stands alone — the subagent shares no memory with you." },
					cwd: { type: "string", description: "Where it works: 'desk', 'sandbox', or an absolute folder path. Defaults to 'desk'." },
					worktree: { type: "boolean", description: "True to have it work in an isolated git worktree (a new branch deskwork/<runId> cut from HEAD). The folder must be inside a repo with commits; the subagent creates the worktree itself and reports where its changes landed. Defaults to false." },
				},
				required: ["roleId", "task"],
				additionalProperties: false,
			},
			async execute(_id, params, signal) {
				const r = await teamCall("/api/team/spawn", { roleId: params?.roleId, task: params?.task, cwd: params?.cwd, worktree: params?.worktree === true }, undefined, signal);
				if (r.error) return txt(`(the subagent was not spawned: ${r.error})`);
				const wt = r.run?.worktree;
				return txt(`Spawned subagent "${r.run?.roleName}" (run ${r.run?.runId}) in ${r.run?.cwd}${wt ? `, working in an isolated git worktree (branch ${wt.branch} at ${wt.path} — it will create it and report where its changes are)` : ""}. You will be woken with its report when it finishes.`);
			},
		});

		pi.registerTool({
			name: "team_status",
			label: "Team status",
			description: "List the subagents on this desk — their role, task, state (running/idle/done/failed/aborted/interrupted) and last report. Pass runId to see one.",
			parameters: {
				type: "object",
				properties: { runId: { type: "string", description: "Optional: limit to one run." } },
				additionalProperties: false,
			},
			async execute(_id, params, signal) {
				const r = await teamCall("/api/team/runs", undefined, params?.runId ? { runId: params.runId } : undefined, signal);
				if (r.error) return txt(`(could not read the team status: ${r.error})`);
				const runs = r.runs || [];
				if (!runs.length) return txt("No subagents have run on this desk yet.");
				const lines = runs.map((x: any) => `- ${x.roleName} (${x.runId}) [${x.status}${x.state === "working" ? ", working" : ""}]: ${x.task}${x.worktree ? ` — worktree: branch ${x.worktree.branch} at ${x.worktree.path}` : ""}${x.lastReport ? ` — last report: ${x.lastReport}` : ""}${x.error ? ` — error: ${x.error}` : ""}`);
				return txt(`Subagents on this desk:\n${lines.join("\n")}`);
			},
		});

		pi.registerTool({
			name: "team_message",
			label: "Message subagent",
			description:
				"Send a message to a subagent. While it is working the message is steered into its current turn; while it is idle it starts a new turn (which costs tokens). " +
				"Use it to redirect a subagent, give it more information, or ask a follow-up.",
			parameters: {
				type: "object",
				properties: {
					runId: { type: "string", description: "Which run to message." },
					text: { type: "string", description: "The message." },
				},
				required: ["runId", "text"],
				additionalProperties: false,
			},
			async execute(_id, params, signal) {
				const r = await teamCall("/api/team/message", { runId: params?.runId, text: params?.text }, undefined, signal);
				if (r.error) return txt(`(the message was not delivered: ${r.error})`);
				if (!r.ok) return txt(`(the message was not delivered: ${r.error || `the run is ${r.status}`})`);
				return txt(`Message ${r.delivered === "steer" ? "steered into the running turn" : "delivered — it starts a new turn"}.`);
			},
		});

		pi.registerTool({
			name: "team_abort",
			label: "Abort subagent",
			description: "Stop a running subagent. Its work so far stays in its trace; it will not report.",
			parameters: {
				type: "object",
				properties: { runId: { type: "string", description: "Which run to abort." } },
				required: ["runId"],
				additionalProperties: false,
			},
			async execute(_id, params, signal) {
				const r = await teamCall("/api/team/abort", { runId: params?.runId }, undefined, signal);
				if (r.error) return txt(`(the subagent was not aborted: ${r.error})`);
				return txt(`Aborted run ${params?.runId}.`);
			},
		});

		pi.registerTool({
			name: "team_trace",
			label: "Subagent trace",
			description:
				"Read a subagent's activity trace — what it said, thought and ran. Pass tail for just the last N entries (default 40); the full file is at .desk/team/runs/<runId>/trace.jsonl and can be read with the read tool.",
			parameters: {
				type: "object",
				properties: {
					runId: { type: "string", description: "Which run's trace to read." },
					tail: { type: "number", description: "Optional: only the last N entries." },
				},
				required: ["runId"],
				additionalProperties: false,
			},
			async execute(_id, params, signal) {
				const r = await teamCall("/api/team/trace", undefined, { runId: params?.runId, tail: params?.tail != null ? String(params.tail) : undefined }, signal);
				if (r.error) return txt(`(could not read the trace: ${r.error})`);
				const entries = (r.entries || []).map((e: any) => {
					if (e.t === "say") return `said: ${String(e.text || "").slice(0, 300)}`;
					if (e.t === "think") return `thought: ${String(e.text || "").slice(0, 200)}`;
					if (e.t === "tool") return `${e.phase} ${e.name}${e.args ? ` (${e.args})` : ""}${e.preview ? ` — ${e.preview}` : ""}`;
					if (e.t === "you" || e.t === "steer") return `received: ${String(e.text || "").slice(0, 200)}`;
					return `${e.t}: ${String(e.text || "").slice(0, 200)}`;
				});
				return txt(`Trace for ${r.runId} (${r.total} entries, showing ${entries.length}):\n${entries.join("\n") || "(empty)"}`);
			},
		});
	}

	/* The team clause, added to the system prompt only when this desk has a team on. It is appended to
	   appendSystemPrompt (the prompt's addendum section), so pi diffs it like any other section and the
	   cached prefix survives. Off means this handler never runs: no clause, no mention. */
	if (TEAM_ON) {
		pi.on("before_agent_start", async (event: any) => {
			const opts = event?.systemPromptOptions;
			if (!opts || typeof opts.appendSystemPrompt !== "string") return;
			opts.appendSystemPrompt +=
				"\n\n## You have a Team at this desk\n\n" +
				"This desk has a team of subagents at your disposal. You are always the top-level project manager: " +
				"you decide what work to hand down, and the subagents do it in the background while you coordinate.\n\n" +
				"- `team_list` shows the library and this desk's team. When the human asks to define or change a team — or if this desk has the switch on but no team yet — " +
				"interview them role by role (name, responsibilities, what it should never do, model/thinking preference) with ask_user, then `team_save`. " +
				"A team you save is placed at this desk when it has none, so the whole loop — talk, interview, save, spawn — happens in conversation.\n" +
				"- `team_spawn` employs a role for a task. It runs fresh and independently; you share no memory with it, so the task must stand alone. " +
				"Choose its working folder: 'desk', 'sandbox', or a named folder. Spawning costs real tokens — do not spawn casually.\n" +
				"- For a repo task, decide per spawn whether the subagent works in an isolated git worktree (`worktree: true`) or directly on the current branch. " +
				"Use a worktree for parallel or risky work on the same repo — several subagents on one repo, or changes you want reviewable before they land; each gets its own " +
				"branch cut from HEAD and creates the worktree itself. Leave it off for small changes that should land on the current branch, or for read-only tasks. " +
				"A worktree run's report names the branch and path where its changes are; merging or deleting the worktree is the human's call — say so in your report to them.\n" +
				"- When a subagent finishes or fails you are woken with a `[team]` message carrying its report. Read it, then decide: promote its work, " +
				"hand it a follow-up with `team_message`, or move on.\n" +
				"- `team_status` lists the runs; `team_trace` reads what a subagent did; `team_message` steers a working subagent or gives an idle one new work; " +
				"`team_abort` stops one.\n" +
				"- Subagents do not talk to the human. If one is blocked it says so in its report; you decide whether to unblock it, reassign, or ask the human.";
		});
	}

	/* ---------------- pruning the context ----------------
	   The Activity trace panel's "prune tool calls" button lands here as an extension command: the
	   DeskWork server sends the literal line "/prune-tool-results [keep]" over RPC, which executes
	   immediately — no LLM call, nothing added to the transcript. It keeps only the most recent `keep`
	   tool call results in the model's context and replaces every older one with a one-line stub via
	   a context_edit entry: append-only, so the transcript itself is never rewritten, and pairing
	   stays valid (a provider rejects a tool_use whose tool_result vanished, so the result message is
	   stubbed rather than omitted — its projected content becomes [{type:"text", text: STUB}]).
	   The agent rebuilds its context from the session at every model request, so the next turn sees
	   the pruned shape with nothing else to do.

	   ctx.sessionManager is typed as the read-only face of SessionManager, but the runtime object is
	   the real one the agent session itself writes through — appendContextEdit is how pi persists its
	   own recovery omissions. */
	const PRUNE_STUB = "[older tool call result removed from context to save space — the tool ran; only its output was dropped]";
	pi.registerCommand("prune-tool-results", {
		description: "DeskWork maintenance (invoked by the server, not the assistant): cut every tool call result older than the most recent N (default 7) from the model's context.",
		handler: async (args, ctx) => {
			const keep = Math.max(0, Math.floor(Number(String(args).trim())) || 0) || 7;
			const sm = ctx.sessionManager as any;
			if (typeof sm.appendContextEdit !== "function") {
				ctx.ui.notify("Could not prune: this pi build does not expose context edits to extensions.", "error");
				return;
			}
			// buildContextEntries is the compaction-aware list the model context is built from: pruning
			// exactly these means a count that matches what the assistant will actually stop seeing.
			// Entries already carrying a context edit (an earlier prune, say) are skipped: their result
			// is already out of context, so counting them again would prune the wrong tail and the
			// "kept N" promise would quietly turn into "kept N usable".
			const entries = sm.buildContextEntries();
			const edited = new Set(entries.filter((e) => e.type === "context_edit").map((e) => e.targetId));
			const resultIds = [];
			for (const entry of entries) {
				if (entry.type === "message" && entry.message?.role === "toolResult" && !edited.has(entry.id)) resultIds.push(entry.id);
			}
			if (resultIds.length <= keep) {
				ctx.ui.notify(`Nothing to prune — only ${resultIds.length} tool call result${resultIds.length === 1 ? "" : "s"} in context (keeping ${keep}).`, "info");
				return;
			}
			const doomed = resultIds.slice(0, resultIds.length - keep); // root-first order: the head is the oldest
			for (const id of doomed) sm.appendContextEdit(id, { content: PRUNE_STUB });
			ctx.ui.notify(`Pruned ${doomed.length} older tool call result${doomed.length === 1 ? "" : "s"} from context — kept the ${keep} most recent.`, "info");
		},
	});

	/* ---------------- Computer Use is the human's switch ----------------
	   DeskWork seats this process with DESKWORK_COMPUTER_USE=on|off (see server/pi.js) and only hands out
	   skills/computer-use when it is on, so an assistant that was never given the capability is not
	   even told it exists. This guard is what makes "off" mean more than that: without it "off" would
	   be a suggestion, and a shell is already in the assistant's hands. So while the switch is off, a
	   `bash` call that names the driver is refused here before it runs — and the refusal is written to
	   be passed along, not routed around.

	   Scope, stated honestly: this blocks the computer-use driver, which is the capability the switch
	   is about. It is not a sandbox — bash can still do a great deal, and the desk was never a cage.
	   What the switch buys is that the one capability the human must say yes to cannot be reached by
	   accident or by ambition.
	*/
	const COMPUTER_USE_ON = process.env.DESKWORK_COMPUTER_USE === "on";
	// the CLI is spelled cua-driver (any case); the app bundle is spelled CuaDriver.app, and that one is
	// matched case-sensitively so a sentence about "cuadriver" is not mistaken for reaching for it
	const DRIVER_RE = /\bcua[-_]driver\b|\bCuaDriver\b/;
	const OFF_REASON =
		"Computer Use is switched off in this DeskWork install, so this desk may not drive the desktop: " +
		"DeskWork will not run the cua-driver CLI, install it, or start its daemon on your behalf. " +
		"Say so in one line and let the human decide \u2014 Settings \u25b8 Computer Use is their switch. " +
		"Do not look for another way to move the mouse, type into an app, or capture their screen.";

	function mentionsDriver(value) {
		if (typeof value === "string") return DRIVER_RE.test(value);
		if (Array.isArray(value)) return value.some(mentionsDriver);
		if (value && typeof value === "object") return Object.values(value).some(mentionsDriver);
		return false;
	}

	pi.on("tool_call", (event) => {
		if (COMPUTER_USE_ON) return; // the human said yes: nothing to gate
		// an MCP bridge would name its tools mcp__cua-driver__*; today pi reaches the driver through bash
		if (/^(mcp__)?cua[-_]driver/i.test(String(event.toolName || ""))) return { block: true, reason: OFF_REASON };
		if (event.toolName !== "bash") return;
		if (!mentionsDriver(event.input && event.input.command)) return;
		return { block: true, reason: OFF_REASON };
	});
}
