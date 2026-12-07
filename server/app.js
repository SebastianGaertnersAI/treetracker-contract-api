const express = require('express');
const cors = require('cors');

const log = require('loglevel');
const HttpError = require('./utils/HttpError');
const { errorHandler } = require('./utils/utils');
const { handlerWrapper } = require('./utils/utils');
const router = require('./routes');

const app = express();

if (process.env.NODE_ENV === 'development') {
  log.info('disable cors');
  app.use(cors());
}

/*
 * Check request
 */
app.use(
  handlerWrapper(async (req, _res, next) => {
    if (req.path === '/document' && req.method === 'POST') {
      if (!req.headers?.['content-type']?.includes('multipart/form-data')) {
        throw new HttpError(
          415,
          'Invalid content type. Endpoint only supports multipart/form-data',
        );
      }
      return next();
    }
    if (
      req.method === 'POST' ||
      req.method === 'PATCH' ||
      req.method === 'PUT'
    ) {
      if (req.headers['content-type'] !== 'application/json') {
        throw new HttpError(
          415,
          'Invalid content type. API only supports application/json',
        );
      }
    }
    return next();
  }),
);

app.use(express.urlencoded({ extended: false })); // parse application/x-www-form-urlencoded
app.use(express.json()); // parse application/json

// Contract administration owns its writes and independently verifies caller identity.
const { createAdminRouter, legacyWrites } = require('./admin/router');
const contractPool = require('./admin/database').createPool();
require('./admin/captureAllocation').startCaptureAllocator(contractPool);

app.use('/admin', createAdminRouter({ pool: contractPool }));
app.use(legacyWrites({ pool: contractPool }));

// routers
app.use('/', router);

// Global error handler
app.use(errorHandler);

const { version } = require('../package.json');

app.get('*', function (req, res) {
  res.status(200).send(version);
});

module.exports = app;
