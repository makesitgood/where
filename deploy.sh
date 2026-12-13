#!/bin/bash

# S3 Deploy Script for Ambient Scene Mixer
# Uploads files with cache-control headers to force fresh downloads

BUCKET_NAME="where.makesitgood.net"
TIMESTAMP=$(date +%s)

echo "🚀 Deploying to S3 bucket: $BUCKET_NAME"
echo "⏰ Timestamp: $TIMESTAMP"
echo ""

# Upload HTML with no-cache headers
echo "📤 Uploading ambient-mixer.html..."
aws s3 cp ambient-mixer.html s3://$BUCKET_NAME/ambient-mixer.html \
  --cache-control "max-age=0, no-cache, must-revalidate" \
  --content-type "text/html" \
  --metadata "version=$TIMESTAMP"

if [ $? -eq 0 ]; then
    echo "✅ Deploy successful!"
    echo "🌐 Your site: http://$BUCKET_NAME/ambient-mixer.html"
    echo ""
    echo "Note: Users may need to hard refresh (Ctrl+Shift+R / Cmd+Shift+R)"
else
    echo "❌ Deploy failed!"
    exit 1
fi
