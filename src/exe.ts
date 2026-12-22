import { startServer } from './app.ts';

// TSENOMER_NO_OPEN=1 is used for automated checks so no browser window opens.
startServer({ openBrowser: process.env.TSENOMER_NO_OPEN !== '1' });
