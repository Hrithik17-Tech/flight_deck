import type { RadarRates } from '../../domain/opportunity';
import { RATE_CARD } from '../scoreboard/scoreData';

/** A build day is 8 working hours, priced at the rate card's loaded staff time. */
export const HOURS_PER_PERSON_DAY = 8;

export const RADAR_RATES: RadarRates = {
  rupeesPerEnrolment: RATE_CARD.rupeesPerEnrolment,
  rupeesPerHour: RATE_CARD.rupeesPerHour,
  hoursPerPersonDay: HOURS_PER_PERSON_DAY,
};
