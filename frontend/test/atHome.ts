// Every test runs in a house in London, so a day is never quietly taken for UTC's
// in summer. Loaded before each test file (package.json).
import { settle } from '../../shared/place';

settle({ timezone: 'Europe/London' });
