import { registerDecorator, ValidationOptions } from 'class-validator';

const DAY = /^\d{4}-\d{2}-\d{2}$/;

/**
 * @cc [owner:nareshshah139,label:validation] purchase-dates-are-real-calendar-days
 * A purchase invoice date MUST be a YYYY-MM-DD day that exists on the calendar, and the API MUST
 * reject one that does not with a 400 instead of saving the day the JavaScript date rolls it to.
 * The check is made in UTC, so no timezone moves a saved day.
 */
export function isCalendarDate(value: unknown): value is string {
  if (typeof value !== 'string' || !DAY.test(value)) return false;
  const parsed = new Date(`${value}T00:00:00.000Z`);
  return (
    !Number.isNaN(parsed.getTime()) &&
    parsed.toISOString().slice(0, 10) === value
  );
}

export const calendarDateMessage = (field: string) =>
  `${field} must be a real calendar date in YYYY-MM-DD format`;

export function IsCalendarDate(options?: ValidationOptions): PropertyDecorator {
  return (target, propertyKey) =>
    registerDecorator({
      name: 'isCalendarDate',
      target: target.constructor,
      propertyName: propertyKey as string,
      options: {
        message: (args) =>
          `${calendarDateMessage(args.property)}, for example 2026-04-30`,
        ...options,
      },
      validator: { validate: isCalendarDate },
    });
}
