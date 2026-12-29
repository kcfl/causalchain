import type { ShipmentEventType } from '@/services/api/tracking';

const CITY: Record<string, string> = {
  AMD: 'Ahmedabad',
  BLR: 'Bengaluru',
  BOM: 'Mumbai',
  CCU: 'Kolkata',
  DEL: 'Delhi',
  HYD: 'Hyderabad',
  MAA: 'Chennai',
  NAG: 'Nagpur',
};

export const cityName = (code: string) => CITY[code] ?? code;

export const STOPS = ['Created', 'Picked up', 'In transit', 'Out for delivery', 'Delivered'] as const;

const STOP_INDEX: Record<Exclude<ShipmentEventType, 'DELIVERY_EXCEPTION'>, number> = {
  SHIPMENT_CREATED: 0,
  PICKED_UP: 1,
  ARRIVED_AT_FACILITY: 2,
  DEPARTED_FACILITY: 2,
  IN_TRANSIT: 2,
  OUT_FOR_DELIVERY: 3,
  DELIVERED: 4,
};

/** Furthest stop reached; a delivery problem keeps the parcel where it got to. */
export function reachedStop(types: ShipmentEventType[]): number {
  for (let i = types.length - 1; i >= 0; i--) {
    const type = types[i];
    if (type !== 'DELIVERY_EXCEPTION') return STOP_INDEX[type];
  }
  return 0;
}

export function statusSentence(status: ShipmentEventType, facility: string, destination: string): string {
  const here = cityName(facility);
  switch (status) {
    case 'SHIPMENT_CREATED':
      return `Waiting for pickup in ${here}`;
    case 'PICKED_UP':
      return `Picked up in ${here}`;
    case 'ARRIVED_AT_FACILITY':
      return `Arrived in ${here}`;
    case 'DEPARTED_FACILITY':
      return `Left ${here}`;
    case 'IN_TRANSIT':
      return `On its way to ${cityName(destination)}`;
    case 'OUT_FOR_DELIVERY':
      return `Out for delivery in ${here}`;
    case 'DELIVERED':
      return `Delivered in ${here}`;
    case 'DELIVERY_EXCEPTION':
      return `Delivery problem in ${here}`;
  }
}

export function timeAgo(iso: string, now = Date.now()): string {
  const seconds = Math.max(0, Math.round((now - Date.parse(iso)) / 1000));
  if (seconds < 10) return 'Just now';
  if (seconds < 60) return `${seconds} seconds ago`;
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return `${minutes} min ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `${hours} ${hours === 1 ? 'hour' : 'hours'} ago`;
  const days = Math.round(hours / 24);
  return `${days} ${days === 1 ? 'day' : 'days'} ago`;
}
