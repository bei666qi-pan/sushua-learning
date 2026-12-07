-- Local bulk acceptance uses twelve network-bound worker lanes after removing
-- the office-process bottleneck. The site-wide limit remains the final guard.
UPDATE capacity_policy SET user_limit=12 WHERE id=true AND user_limit<12;
