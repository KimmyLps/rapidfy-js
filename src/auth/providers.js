'use strict';

const { decode } = require('./jwt');

/** Google sends who the user is as claims in a token, next to the access token. */
function readGoogleProfile({ tokens, clientId }) {
    // It comes straight from Google over HTTPS, so its signature adds nothing (OpenID Connect Core 3.1.3.7).
    const claims = decode(String(tokens.id_token).split('.')[1] || '');
    if (!claims || !['https://accounts.google.com', 'accounts.google.com'].includes(claims.iss)
        || claims.aud !== clientId || !(claims.exp > Date.now() / 1000 - 60)) return null;
    const emailVerified = claims.email_verified === true;
    return {
        id: claims.sub,
        email: claims.email,
        emailVerified,
        // Google Accounts can have an address of another service too. Google checked it once, and it can have a new owner since.
        emailAuthoritative: emailVerified && (/@gmail\.com$/i.test(claims.email) || Boolean(claims.hd)),
        name: claims.name,
        picture: claims.picture,
        raw: claims,
    };
}

async function readGitHubProfile({ get }) {
    const [user, emails] = await Promise.all([
        get('https://api.github.com/user'),
        // The address in `user` is the public one, which says nothing about whether it was checked.
        get('https://api.github.com/user/emails', { optional: true }),
    ]);
    const primary = Array.isArray(emails) ? emails.find((entry) => entry.primary) : undefined;
    return {
        id: user.id,
        email: primary && primary.email,
        emailVerified: Boolean(primary) && primary.verified === true,
        name: user.name || user.login,
        picture: user.avatar_url,
        raw: user,
    };
}

module.exports = {
    google: {
        name: 'google',
        label: 'Google',
        authorizeUrl: 'https://accounts.google.com/o/oauth2/v2/auth',
        tokenUrl: 'https://oauth2.googleapis.com/token',
        scope: 'openid email profile',
        getProfile: readGoogleProfile,
    },
    github: {
        name: 'github',
        label: 'GitHub',
        authorizeUrl: 'https://github.com/login/oauth/authorize',
        tokenUrl: 'https://github.com/login/oauth/access_token',
        scope: 'user:email',
        getProfile: readGitHubProfile,
    },
};
