# BYU Ballard Center - Semantic Publication Search

A professional web application for semantic search of BYU publications using React, Vite, and the BAAI/bge-large-en-v1.5 embedding model.

## Features

- 🔍 Semantic search across BYU publications
- 📊 Real-time similarity scoring
- 📄 Publication details display
- 🎨 Professional, modern UI design
- ⚡ Fast and responsive

## Setup

1. Install dependencies:
```bash
npm install
```

2. Make sure the Excel file `2023PubsWithEmbeddings2.xlsx` is in the `public` folder (or root directory for Vite to serve it)

3. Start the development server:
```bash
npm run dev
```

4. Build for production:
```bash
npm run build
```

## Usage

1. Enter your search query in the search box
2. Adjust the "Top K" value to control how many results to return
3. Click "Search" to find related publications
4. View results with similarity scores and publication details

## Technology Stack

- React 18
- Vite
- @gradio/client for API integration
- xlsx for Excel file parsing

## API

The app connects to a Hugging Face Space at `christiaylor/semantic-search-v2` which uses the BAAI/bge-large-en-v1.5 embedding model.

