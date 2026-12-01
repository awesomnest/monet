# Architecture guidelines for AI agents

Start with the architecture analysis and its PNG previews. Check the relevant page's status and read its legend for arrow direction. Use the Draw.io source for edits or to inspect cell metadata and connector endpoints. [Architecture guide and previews](README.md) · [Draw.io source](solution.drawio)

## Describing architecture

1. Identify the stakeholder question, viewpoint and baseline revision. Trace the normal entry point through controller, module, service, transaction and test. Cite precise repository paths or plan decisions. Mark unsupported claims as open and describe the evidence needed to settle them.
2. Define a bounded context by its ubiquitous language, model, rules and stewardship. Check model terms with the domain owner. Identify actor, owner and beneficiary separately. Group responsibilities by changes in meaning and invariants. Treat module layout, database relations and deployment as evidence about the implementation.
3. Build a context map with upstream supplier, downstream consumer and exchanged language. Document who owns translation and the actual collaboration arrangement. Treat Evans patterns as claims requiring evidence. For example, name a Shared Kernel only when teams agree on the subset and coordinate changes to it.
4. Use ArchiMate 4 common-domain Service, Function, Process and Event where applicable, and application-domain Application Component, Application Interface and Data Object. Use Assignment for performer to behavior, Realization for behavior to service, Serving for provider to consumer, Access for reads or writes and Triggering for causal order. Model a bounded context with DDD notation or a clearly labeled Grouping when an ArchiMate view needs it.
5. For each cross-context contract, describe the operation, model owner, data exchanged, failure behavior, retry identity and consistency boundary. Show observed coupling in the baseline and mark proposed interfaces in target views. Update the analysis and relevant Draw.io pages together. Open the file and check page names, legend, relationships, readable labels and connector endpoints before review.
6. Whenever `solution.drawio` changes, re-export every page to PNG and include the source and preview updates in the same pull request. Check that each page has a matching preview link and inspect the images for clipping. [Export instructions](README.md#export-diagram-previews)

## Reading architecture as a developer

1. Find the owning context and the relevant state. Use current views to locate implementation and the target views when the assigned change adopts a proposal. Check code, migrations, tests, and [README.md](../../README.md) for the affected path. If documentation and code disagree, state the conflict and the behavior you observed in the change review.
2. Implement behavior in the context that owns its rules. Consume the owner's operation or published model, and translate at the receiving boundary when meaning differs. Use stable references across contexts. Keep changes to existing cross-context writes scoped and report any coupling the change adds or removes.
3. Follow authorization and data-handling rules at the normal entry point. Preserve decimal money, existing audit and transaction semantics, stable receipt booking identity, and separation of raw receipt evidence from normal output. Keep optional AI suggestions subject to the plan's review and privacy rules.
4. Verify caller compatibility, rollbacks, repeated actions and concurrency where the change affects them. Start with the integration suites referenced in the analysis. When scope, ownership, a contract or an invariant changes, update the relevant architecture view and decision text in the same PR and link the evidence.
