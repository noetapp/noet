#!/bin/sh
# Apache in the foreground, plus the relay's hourly sweep (expiry), run as the web server's user.
set -e
install -d -o www-data -g www-data -m 0700 /data
chown -R www-data:www-data /data
( while sleep 3600; do su -s /bin/sh www-data -c 'php /opt/noet-relay/relay.php --sweep' || true; done ) &
exec apache2-foreground
