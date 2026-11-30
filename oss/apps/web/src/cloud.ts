/**
 * The waiting list for Uptimizr Cloud, the planned hosted version (ADR 0055).
 *
 * This is the only place in the repository allowed to name the hosted app's host: the scrub gate
 * (`scripts/scrub-gate.sh`) exempts this one file. The marketing site links here and says nothing
 * else about the hosted version: no pricing, features or dates. The docs, `llms.txt` and the
 * packages stay about the open-source collector only.
 */
export const CLOUD_WAITLIST_URL = "https://app.uptimizr.com";
