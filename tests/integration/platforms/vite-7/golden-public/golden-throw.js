// A classic script that throws while it runs. Loaded from the page's own
// origin, the error reaches the page with its message and error object.
// Loaded from 127.0.0.1, it is a cross-origin script without CORS, so the
// browser reports the error only as 'Script error.', with no error object.
throw new Error('golden script error');
