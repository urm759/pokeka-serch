const DAY = 24 * 60 * 60 * 1000;
const JST = 9 * 60 * 60 * 1000;
const GRACE = 30 * 60 * 1000;
const WORKFLOW = 'daily-fast-update.yml';
const RUN_NAME = 'Daily Fast Update';
const SLOTS = [
  {name: 'morning', schedule: '30 19 * * *', offset: (4 * 60 + 30) * 60 * 1000},
  {name: 'evening', schedule: '0 8 * * *', offset: 17 * 60 * 60 * 1000},
];

function occurrence(slot, time) {
  // A delayed schedule belongs to the latest occurrence of its own cron at creation.
  const jstDay = Math.floor((time + JST - slot.offset) / DAY) * DAY;
  const date = new Date(jstDay).toISOString().slice(0, 10);
  return {name: slot.name, key: `${date}-${slot.name}`, nominal: jstDay + slot.offset - JST};
}

function latestSlot(now) {
  return SLOTS.map(slot => occurrence(slot, now)).sort((a, b) => b.nominal - a.nominal)[0];
}

function slotForEvent(event, schedule, input, createdAt) {
  if (event === 'workflow_dispatch' && !input) return null;
  const slot = SLOTS.find(s => (event === 'schedule' && s.schedule === schedule)
    || (event === 'workflow_dispatch' && s.name === input));
  const time = Date.parse(createdAt);
  if (!slot || !Number.isFinite(time)) throw Error('Daily slot or run creation time is invalid');
  return occurrence(slot, time);
}

function runMatchesSlot(run, slot) {
  const time = Date.parse(run.created_at);
  if (run.head_branch !== 'main' || !Number.isFinite(time) || time < slot.nominal) return false;
  if (run.event === 'schedule') {
    const scheduled = SLOTS.find(s => run.display_title === `${RUN_NAME} [cron ${s.schedule}]`);
    // A run created from the old workflow has no cron in its title. Suppress
    // dispatch during cutover when it could already represent this slot.
    return !scheduled || occurrence(scheduled, time).key === slot.key;
  }
  const dispatched = SLOTS.find(s => run.display_title === `${RUN_NAME} [slot ${s.name}]`);
  return run.event === 'workflow_dispatch' && Boolean(dispatched) && occurrence(dispatched, time).key === slot.key;
}

module.exports = {GRACE, WORKFLOW, latestSlot, slotForEvent, runMatchesSlot};
