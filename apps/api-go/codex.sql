-- Existing grants use ChatGPT's fixed client and redirect.
ALTER TABLE nodeira_pilot.connectors
 ADD COLUMN client_id text NOT NULL DEFAULT 'https://chatgpt.com/oauth/client.json',
 ADD COLUMN redirect_uri text NOT NULL DEFAULT 'https://chatgpt.com/connector_platform_oauth_redirect';
