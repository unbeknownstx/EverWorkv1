// Starter prices in USD cents. Each minimum applies to one visit.
export const services = [
  {
    id: 'floor-buffing',
    name: 'Floor Buffing',
    category: 'floors',
    description: 'Restore shine to hard floors and reduce light scuffs in high-traffic areas.',
    unit: 'sq ft',
    rate: 22,
    minimum: 17500,
    step: 1,
    quantityMin: 1,
    quantityMax: 250000,
    defaultQuantity: 1000,
    frequency: false,
  },
  {
    id: 'strip-wax',
    name: 'Strip & Wax',
    category: 'floors',
    description: 'Remove old finish and apply fresh coats to protect compatible commercial flooring.',
    unit: 'sq ft',
    rate: 65,
    minimum: 35000,
    step: 1,
    quantityMin: 1,
    quantityMax: 250000,
    defaultQuantity: 1000,
    frequency: false,
  },
  {
    id: 'custodial',
    name: 'Custodial Cleaning',
    category: 'routine',
    description: 'Keep workspaces ready for the day with routine trash, restroom, and surface cleaning.',
    unit: 'sq ft',
    rate: 12,
    minimum: 12000,
    step: 1,
    quantityMin: 1,
    quantityMax: 250000,
    defaultQuantity: 1000,
    frequency: true,
  },
  {
    id: 'pressure-washing',
    name: 'Pressure Washing',
    category: 'specialty',
    description: 'Refresh sidewalks, entryways, and other suitable exterior surfaces.',
    unit: 'sq ft',
    rate: 25,
    minimum: 17500,
    step: 1,
    quantityMin: 1,
    quantityMax: 250000,
    defaultQuantity: 1000,
    frequency: false,
  },
  {
    id: 'high-dusting',
    name: 'High Dusting',
    category: 'specialty',
    description: 'Remove built-up dust from high ledges, exposed beams, vents, and fixtures.',
    unit: 'hours',
    rate: 9500,
    minimum: 19000,
    step: 1,
    quantityMin: 1,
    quantityMax: 80,
    defaultQuantity: 2,
    frequency: false,
  },
  {
    id: 'handyman',
    name: 'Handyman Services',
    category: 'specialty',
    description: 'Get help with small facility repairs, adjustments, and general upkeep.',
    unit: 'hours',
    rate: 8500,
    minimum: 17000,
    step: 1,
    quantityMin: 1,
    quantityMax: 80,
    defaultQuantity: 2,
    frequency: false,
  },
];

// Recurring options are estimated across four weeks.
export const frequencies = [
  { id: 'once', label: 'One-time', visits: 1 },
  { id: 'weekly', label: 'Weekly', visits: 4 },
  { id: 'twice-weekly', label: 'Twice a week', visits: 8 },
];

export function estimate(items) {
  if (!Array.isArray(items)) {
    throw new TypeError('Choose services from the menu.');
  }

  const selected = new Set();
  const lines = [];
  let total = 0;

  for (const item of items) {
    const service = services.find(({ id }) => id === item?.id);
    if (!service) {
      throw new TypeError('Choose a valid service from the menu.');
    }

    const { id, quantity, frequency } = item;
    if (selected.has(id)) {
      throw new TypeError(`Choose ${service.name} only once per request.`);
    }
    selected.add(id);

    const { quantityMin, quantityMax, step, unit } = service;
    if (
      !Number.isInteger(quantity) ||
      quantity < quantityMin ||
      quantity > quantityMax ||
      (quantity - quantityMin) % step !== 0
    ) {
      throw new TypeError(`Enter a valid quantity from ${quantityMin} to ${quantityMax} ${unit} for ${service.name}.`);
    }

    const schedule = frequencies.find(({ id: scheduleId }) => scheduleId === frequency);
    if (!schedule || (!service.frequency && frequency !== 'once')) {
      throw new TypeError(`Choose an available schedule for ${service.name}.`);
    }

    const pricePerVisit = Math.max(service.rate * quantity, service.minimum);
    const lineTotal = pricePerVisit * schedule.visits;
    lines.push({ id, quantity, frequency, total: lineTotal });
    total += lineTotal;
  }

  return { lines, total };
}
