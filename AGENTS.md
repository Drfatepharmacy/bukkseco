# Project architecture rules

- Use the linked Google Maps browser key only for Maps JavaScript rendering; send Routes requests through an authenticated Edge Function so server credentials stay private.