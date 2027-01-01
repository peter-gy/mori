/**
 * Which `Idempotency-Key` a request goes out under, and how long a key lives.
 *
 * A request whose outcome is unknown leaves its key to the next identical one, so
 * trying again never repeats work. The key is retired as soon as an identical request
 * would ask for something new, which is once the request is known to have landed, or
 * once the host accepted another that ended or replaced what it did.
 *
 * @module
 */
/** The most requests whose keys are kept. The oldest goes first. */
const retained = 64;
/**
 * Takes the key an identical request left behind, or the fresh one. A key goes to one
 * request at a time, so two identical requests at once are two pieces of work.
 */
export const claim = (keys, fresh, same) => {
    const kept = keys.kept.filter((entry) => fresh.since < entry.until);
    const entry = kept.find(({ request }) => same(request, fresh.request)) ?? fresh;
    return {
        entry,
        keys: {
            kept: kept.filter(({ key }) => key !== entry.key),
            sending: entry.intent.anew ? keys.sending : [...keys.sending, entry],
        },
    };
};
/** Lets the keys of the requests `moved` accepts go, now or once they settle. */
const retire = ({ kept, sending }, moved) => ({
    kept: kept.filter((entry) => !moved(entry)),
    sending: sending.filter((entry) => !moved(entry)),
});
/** A request ended without a definite answer, and leaves its key unless it was retired. */
export const doubt = ({ kept, sending }, entry) => ({
    kept: sending.some(({ key }) => key === entry.key)
        ? [...kept, entry].slice(-retained)
        : kept,
    sending: sending.filter(({ key }) => key !== entry.key),
});
/** A request got a definite answer, `accepted` or not. */
export const settle = (keys, entry, accepted) => retire(keys, (other) => other.key === entry.key ||
    (accepted &&
        other.notebook === entry.notebook &&
        other.intent.subject !== null &&
        entry.intent.ends.includes(other.intent.subject)));
/** A stream showed a record of the request that carried `key`, so the request landed. */
export const saw = (keys, key) => retire(keys, (entry) => entry.key === key);
