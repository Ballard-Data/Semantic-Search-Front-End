import { useState, useEffect } from 'react'
import * as XLSX from 'xlsx'
import './App.css'

function App() {
  const [query, setQuery] = useState('')
  const [loading, setLoading] = useState(false)
  const [results, setResults] = useState([])
  const [publications, setPublications] = useState([]) // Original row data for mapping
  const [groupedPublications, setGroupedPublications] = useState(new Map()) // Grouped by title
  const [titleToDocumentIds, setTitleToDocumentIds] = useState(new Map()) // Map title to all document IDs
  const [error, setError] = useState(null)
  const [topK, setTopK] = useState(10)

  // Load publications from Excel file
  useEffect(() => {
    const loadPublications = async () => {
      try {
        const response = await fetch('/2023PubsWithEmbeddings2.xlsx')
        const arrayBuffer = await response.arrayBuffer()
        const workbook = XLSX.read(arrayBuffer, { type: 'array' })
        const sheetName = workbook.SheetNames[0]
        const worksheet = workbook.Sheets[sheetName]
        const data = XLSX.utils.sheet_to_json(worksheet)
        
        console.log('📊 Loaded', data.length, 'rows from Excel')
        
        // Group publications by title
        const grouped = new Map()
        const titleToIds = new Map()
        
        data.forEach((row, index) => {
          const documentId = index + 1 // 1-indexed
          const title = row.TITLE || row.Title || ''
          
          if (!title) return // Skip rows without titles
          
          // Normalize title for grouping (trim and lowercase for comparison)
          const normalizedTitle = title.trim().toLowerCase()
          
          if (!grouped.has(normalizedTitle)) {
            // First occurrence of this title - create grouped publication
            const authors = []
            const firstName = row['First Name'] || row['FIRST NAME'] || ''
            const lastName = row['Last Name'] || row['LAST NAME'] || ''
            
            if (firstName || lastName) {
              authors.push({
                firstName: firstName,
                lastName: lastName,
                college: row['Primary College (Most Recent)'] || row['PRIMARY COLLEGE'] || '',
                department: row['Primary Department (Most Recent)'] || row['PRIMARY DEPARTMENT'] || ''
              })
            }
            
            // Create grouped publication object
            const groupedPub = {
              TITLE: title,
              authors: authors,
              // Keep other fields from first occurrence
              ...Object.fromEntries(
                Object.entries(row).filter(([key]) => {
                  const lowerKey = key.toLowerCase()
                  return !lowerKey.includes('first name') && 
                         !lowerKey.includes('last name') &&
                         !lowerKey.includes('embedding') &&
                         !lowerKey.includes('vector') &&
                         key !== '_combined_text' &&
                         key !== 'TITLE' &&
                         key !== 'Title'
                })
              )
            }
            
            grouped.set(normalizedTitle, groupedPub)
            titleToIds.set(normalizedTitle, [documentId])
          } else {
            // Additional author for existing title
            const groupedPub = grouped.get(normalizedTitle)
            const firstName = row['First Name'] || row['FIRST NAME'] || ''
            const lastName = row['Last Name'] || row['LAST NAME'] || ''
            
            if (firstName || lastName) {
              // Check if this author already exists
              const authorExists = groupedPub.authors.some(a => 
                a.firstName === firstName && a.lastName === lastName
              )
              
              if (!authorExists) {
                groupedPub.authors.push({
                  firstName: firstName,
                  lastName: lastName,
                  college: row['Primary College (Most Recent)'] || row['PRIMARY COLLEGE'] || '',
                  department: row['Primary Department (Most Recent)'] || row['PRIMARY DEPARTMENT'] || ''
                })
              }
            }
            
            // Add this document ID to the list
            const ids = titleToIds.get(normalizedTitle)
            if (!ids.includes(documentId)) {
              ids.push(documentId)
            }
          }
        })
        
        // console.log('📊 Grouped into', grouped.size, 'unique publications')
        // console.log('📊 Sample grouped publication:', Array.from(grouped.values())[0])
        
        setPublications(data)
        setGroupedPublications(grouped)
        setTitleToDocumentIds(titleToIds)
      } catch (err) {
        console.error('Error loading publications:', err)
        setError('Failed to load publications. Please ensure the Excel file is in the public folder.')
      }
    }

    loadPublications()
  }, [])

  const handleSearch = async (e) => {
    e.preventDefault()
    if (!query.trim()) return

    setLoading(true)
    setError(null)
    setResults([])

    try {
      const baseUrl = 'https://christiaylor-semantic-search-v2.hf.space'
      
      // Step 1: POST request to initiate the search
      const postResponse = await fetch(`${baseUrl}/gradio_api/call/predict`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          data: [query.trim(), Math.ceil(topK * 1.5) + 5] // Request 1.5x + 5 buffer to account for deduplication
        })
      })

      // Check if response is HTML (error page) instead of JSON
      const contentType = postResponse.headers.get('content-type')
      if (!contentType || !contentType.includes('application/json')) {
        const text = await postResponse.text()
        console.error('Received HTML instead of JSON:', text.substring(0, 500))
        setError('Server returned an error page instead of JSON. Check the API endpoint and try again.')
        return
      }

      if (!postResponse.ok) {
        throw new Error(`API request failed: ${postResponse.status} ${postResponse.statusText}`)
      }

      const postData = await postResponse.json()
      console.log('📨 POST response:', JSON.stringify(postData, null, 2))
      
      // Check if we got an event_id (async pattern)
      if (postData.event_id) {
        // Step 2: Poll for the result using the event_id
        const eventId = postData.event_id
        // console.log('🔍 Starting polling with event_id:', eventId)
        let pollAttempts = 0
        const maxAttempts = 30 // Maximum 30 attempts (60 seconds with 2s intervals)
        
        while (pollAttempts < maxAttempts) {
          pollAttempts++
          console.log(`📡 Polling attempt ${pollAttempts}/${maxAttempts}...`)
          await new Promise(resolve => setTimeout(resolve, 2000)) // Wait 2 seconds between polls
          
          try {
            // Use GET to /gradio_api/call/predict/{eventId} to fetch the result
            const pollUrl = `${baseUrl}/gradio_api/call/predict/${eventId}`
            console.log('🌐 GET request to:', pollUrl)
            const getResponse = await fetch(pollUrl, {
              method: 'GET',
              headers: {
                'Accept': 'application/json',
              }
            })

            console.log('📥 Response status:', getResponse.status, getResponse.statusText)
            console.log('📥 Response headers:', {
              'content-type': getResponse.headers.get('content-type'),
              'content-length': getResponse.headers.get('content-length')
            })

            if (!getResponse.ok) {
              // If 404 or other error, might still be processing, continue polling
              if (getResponse.status === 404 || getResponse.status === 202) {
                console.log(`⏳ Status ${getResponse.status} - still processing, continuing to poll...`)
                continue
              }
              const errorText = await getResponse.text()
              console.error('❌ Non-OK response body:', errorText.substring(0, 500))
              throw new Error(`Polling request failed: ${getResponse.status} ${getResponse.statusText}`)
            }

            const contentType = getResponse.headers.get('content-type')
            console.log('📄 Content-Type:', contentType)
            
            // Handle Server-Sent Events (SSE) format
            if (contentType && contentType.includes('text/event-stream')) {
              console.log('📡 Detected SSE format, parsing...')
              const text = await getResponse.text()
              console.log('📥 SSE response:', text.substring(0, 500))
              
              // Parse SSE format: "event: complete\ndata: [...]"
              const lines = text.split('\n')
              let eventType = null
              let dataLine = null
              
              for (let i = 0; i < lines.length; i++) {
                if (lines[i].startsWith('event: ')) {
                  eventType = lines[i].substring(7).trim()
                } else if (lines[i].startsWith('data: ')) {
                  dataLine = lines[i].substring(6).trim()
                }
              }
              
              console.log('📊 Parsed SSE - event:', eventType, 'data:', dataLine?.substring(0, 200))
              
              if (eventType === 'complete' && dataLine) {
                try {
                  // The data is a JSON string inside an array, so parse it
                  const dataArray = JSON.parse(dataLine)
                  console.log('📦 Parsed data array:', dataArray)
                  
                  // The first element is a JSON string that needs to be parsed again
                  if (Array.isArray(dataArray) && dataArray.length > 0 && typeof dataArray[0] === 'string') {
                    const results = JSON.parse(dataArray[0])
                    // console.log('✅ Successfully parsed results:', results.length, 'items')
                    // console.log('📋 Sample result:', results[0])
                    // console.log('📋 Results structure:', results.map(r => ({ document_id: r.document_id, similarity_score: r.similarity_score })))
                    updateResults(results)
                    return
                  } else if (Array.isArray(dataArray)) {
                    // Already an array
                    console.log('✅ Results are already an array:', dataArray.length, 'items')
                    console.log('📋 Sample result:', dataArray[0])
                    updateResults(dataArray)
                    return
                  }
                } catch (parseErr) {
                  console.error('❌ Error parsing SSE data:', parseErr)
                  throw new Error(`Failed to parse SSE response: ${parseErr.message}`)
                }
              } else if (eventType === 'error') {
                throw new Error(dataLine || 'Error occurred during processing')
              } else {
                // Still processing, continue polling
                console.log('⏳ SSE event:', eventType, '- continuing to poll...')
                continue
              }
            } else if (!contentType || !contentType.includes('application/json')) {
              // Might be other format, try to parse as text first
              const text = await getResponse.text()
              console.log('⚠️ Non-JSON response (first 500 chars):', text.substring(0, 500))
              
              // Check if it's SSE format even without the right content-type
              if (text.includes('event:') && text.includes('data:')) {
                console.log('📡 Detected SSE format in text response, parsing...')
                const lines = text.split('\n')
                let eventType = null
                let dataLine = null
                
                for (let i = 0; i < lines.length; i++) {
                  if (lines[i].startsWith('event: ')) {
                    eventType = lines[i].substring(7).trim()
                  } else if (lines[i].startsWith('data: ')) {
                    dataLine = lines[i].substring(6).trim()
                  }
                }
                
                if (eventType === 'complete' && dataLine) {
                  try {
                    const dataArray = JSON.parse(dataLine)
                    if (Array.isArray(dataArray) && dataArray.length > 0 && typeof dataArray[0] === 'string') {
                      const results = JSON.parse(dataArray[0])
                      console.log('✅ Successfully parsed SSE results:', results.length, 'items')
                      updateResults(results)
                      return
                    } else if (Array.isArray(dataArray)) {
                      console.log('✅ Results are already an array:', dataArray.length, 'items')
                      updateResults(dataArray)
                      return
                    }
                  } catch (parseErr) {
                    console.error('❌ Error parsing SSE data:', parseErr)
                  }
                }
              }
              
              // If not SSE or couldn't parse, continue polling
              continue
            }

            const statusData = await getResponse.json()
            console.log('📦 Response data:', JSON.stringify(statusData, null, 2))
            
            // Check if we got the final result (array of results)
            // The GET endpoint should return the actual data when ready
            if (Array.isArray(statusData)) {
              // Direct array response - this is the result!
              console.log('✅ Got direct array result with', statusData.length, 'items')
              updateResults(statusData)
              return
            } else if (statusData.data && Array.isArray(statusData.data)) {
              // Data wrapped in a data field
              console.log('✅ Got result in data field with', statusData.data.length, 'items')
              updateResults(statusData.data)
              return
            } else if (statusData.output && Array.isArray(statusData.output)) {
              // Data in output field
              console.log('✅ Got result in output field with', statusData.output.length, 'items')
              updateResults(statusData.output)
              return
            } else if (statusData.msg === 'estimation' || statusData.msg === 'queue_full') {
              // Still waiting in queue, continue polling
              console.log('⏳ Status: estimation/queue_full - continuing to poll...')
              continue
            } else if (statusData.msg === 'process_starts') {
              // Processing has started, continue polling
              console.log('🔄 Status: process_starts - continuing to poll...')
              continue
            } else if (statusData.msg === 'process_completed' || statusData.msg === 'completed') {
              // Processing complete, extract the data
              console.log('✅ Status: process_completed - extracting data...')
              let resultData = null
              
              // Try multiple possible data structures
              if (statusData.output && Array.isArray(statusData.output)) {
                resultData = statusData.output
                // console.log('📊 Found data in output field')
              } else if (statusData.data && Array.isArray(statusData.data)) {
                resultData = statusData.data
                // console.log('📊 Found data in data field')
              } else if (statusData.data && statusData.data.data && Array.isArray(statusData.data.data)) {
                resultData = statusData.data.data
                // console.log('📊 Found data in data.data field')
              } else if (statusData.data && Array.isArray(statusData.data[0])) {
                resultData = statusData.data[0]
                // console.log('📊 Found data in data[0]')
              } else if (Array.isArray(statusData)) {
                resultData = statusData
                // console.log('📊 Found data as direct array')
              } else if (statusData.output && Array.isArray(statusData.output.data)) {
                resultData = statusData.output.data
                // console.log('📊 Found data in output.data field')
              }
              
              if (resultData) {
                // console.log('✅ Successfully extracted', resultData.length, 'results')
                updateResults(resultData)
                return
              } else {
                console.error('❌ Unexpected completed response format:', statusData)
                setError('Unexpected response format from search API')
                return
              }
            } else if (statusData.msg === 'error' || statusData.error) {
              console.error('❌ Error in response:', statusData.error || statusData.message)
              throw new Error(statusData.error || statusData.message || 'An error occurred during processing')
            } else {
              // Check if data is already present (might be in a different format)
              if (statusData.data) {
                const extracted = Array.isArray(statusData.data) ? statusData.data : 
                                 (statusData.data.data && Array.isArray(statusData.data.data) ? statusData.data.data : null)
                if (extracted) {
                  // console.log('✅ Found data in nested structure with', extracted.length, 'items')
                  updateResults(extracted)
                  return
                }
              }
              
              // Unknown message type, log and continue
              console.warn('⚠️ Unknown response format - continuing to poll. Full response:', statusData)
              continue
            }
          } catch (err) {
            console.error('❌ Polling error on attempt', pollAttempts, ':', err)
            if (pollAttempts >= maxAttempts) {
              throw new Error(`Polling failed: ${err.message}`)
            }
            // Continue polling on error (might be transient)
            continue
          }
        }
        
        console.error('⏱️ Polling timed out after', maxAttempts, 'attempts')
        throw new Error('Request timed out. The search took too long to complete.')
      } else {
        // Direct response (synchronous)
        if (postData.data && Array.isArray(postData.data)) {
          updateResults(postData.data)
        } else if (Array.isArray(postData)) {
          updateResults(postData)
        } else {
          console.error('Unexpected response format:', postData)
          setError('Unexpected response format from search API')
        }
      }
    } catch (err) {
      console.error('Search error:', err)
      setError(`Failed to perform search: ${err.message}`)
    } finally {
      setLoading(false)
    }
  }

  const getPublicationById = (documentId) => {
    // documentId maps directly to array index (not 0-based)
    // document_id 1 = publications[1], document_id 2 = publications[2], etc.
    const index = documentId
    
    if (index >= 0 && index < publications.length) {
      const row = publications[index]
      const title = row.TITLE || row.Title || ''
      
      if (!title) return null
      
      // Find the grouped publication for this title
      const normalizedTitle = title.trim().toLowerCase()
      const groupedPub = groupedPublications.get(normalizedTitle)
      
      if (groupedPub) {
        return groupedPub
      }
      
      // Fallback to row data if grouping failed
      return row
    }
    
    console.warn('Could not find publication for document_id:', documentId)
    return null
  }

  const updateResults = (rawResults) => {
    if (!Array.isArray(rawResults)) {
      console.warn('updateResults expected an array but got:', rawResults)
      setResults([])
      return
    }
  
    const deduped = []
    const seenTitles = new Map() // normalized title -> index in deduped
  
    for (const r of rawResults) {
      const pub = getPublicationById(r.document_id)
      if (!pub) continue
  
      const title = (pub.TITLE || pub.Title || '').trim().toLowerCase()
      if (!title) continue
  
      if (!seenTitles.has(title)) {
        seenTitles.set(title, deduped.length)
        deduped.push(r)
        // Stop once we have enough unique results
        if (deduped.length >= topK) {
          break
        }
      } else {
        // Optional: keep the higher similarity_score for that title
        const i = seenTitles.get(title)
        if (r.similarity_score > deduped[i].similarity_score) {
          deduped[i] = r
        }
      }
    }
  
    // Ensure we only return the requested number of results
    setResults(deduped.slice(0, topK))
  }
  
  
  const formatAuthors = (authors) => {
    if (!authors || authors.length === 0) return null
    
    return authors.map((author, index) => {
      const name = [author.firstName, author.lastName].filter(Boolean).join(' ')
      const affiliation = [author.college, author.department].filter(Boolean).join(' - ')
      
      return (
        <div key={index} className="author-item">
          <span className="author-name">{name}</span>
          {affiliation && <span className="author-affiliation"> ({affiliation})</span>}
        </div>
      )
    })
  }

  return (
    <div className="app">
      <header className="header">
        <div className="container">
          <h1>Ballard Center for Social Impact</h1>
          <p className="subtitle">Publication Search</p>
        </div>
      </header>

      <main className="main">
        <div className="container">
          <div className="search-section">
            <form onSubmit={handleSearch} className="search-form">
              <div className="search-input-group">
                <input
                  type="text"
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  placeholder="Enter your search query..."
                  className="search-input"
                  disabled={loading}
                />
                <div className="search-controls">
                  <label className="top-k-label">
                    Number of Results:
                    <input
                      type="number"
                      value={topK}
                      onChange={(e) => setTopK(Math.max(1, parseInt(e.target.value) || 10))}
                      min="1"
                      max="100"
                      className="top-k-input"
                      disabled={loading}
                    />
                  </label>
                  <button
                    type="submit"
                    className="search-button"
                    disabled={loading || !query.trim()}
                  >
                    {loading ? 'Searching...' : 'Search'}
                  </button>
                </div>
              </div>
            </form>
          </div>

          {error && (
            <div className="error-message">
              {error}
            </div>
          )}

          {results.length > 0 && (
            <div className="results-section">
              {/* <h3 className="results-title">
                Found {results.length} {results.length === 1 ? 'result' : 'results'}
              </h3> */}
              <div className="results-list">
                {results.map((result, index) => {
                  const publication = getPublicationById(result.document_id)
                  return (
                    <div key={index} className="result-card">
                      <div className="result-header">
                        <span className="result-rank">#{index + 1}</span>
                        <span className="result-score">
                          Similarity: {(result.similarity_score * 100).toFixed(2)}%
                        </span>
                        {/* <span className="result-id">ID: {result.document_id}</span> */}
                      </div>
                      {publication ? (() => {
                        // Handle grouped publication with authors
                        const authors = publication.authors
                        const hasAuthors = authors && Array.isArray(authors) && authors.length > 0
                        
                        // Get other fields (excluding title and authors)
                        const displayFields = Object.entries(publication)
                          .filter(([key]) => {
                            const lowerKey = key.toLowerCase()
                            return key !== 'authors' &&
                                   key !== 'TITLE' &&
                                   key !== 'Title' &&
                                   !lowerKey.includes('embedding') && 
                                   !lowerKey.includes('vector') &&
                                   key !== '_publicationIndex' &&
                                   key !== '__rowNum__' &&
                                   key !== '_combined_text'
                          })
                          .map(([key, value]) => {
                            if (value === null || value === undefined || value === '') {
                              return null
                            }
                            if (typeof value === 'string' && value.length > 1000 && key.toLowerCase() !== 'title') {
                              return null
                            }
                            return { key, value: String(value) }
                          })
                          .filter(Boolean)
                        
                        return (
                          <div className="result-content">
                            {/* Title */}
                            {publication.TITLE && (
                              <div className="result-field result-title-field">
                                <strong>Title:</strong> <span>{publication.TITLE}</span>
                              </div>
                            )}
                            
                            {/* Authors */}
                            {hasAuthors && (
                              <div className="result-field result-authors-field">
                                <strong>{authors.length === 1 ? 'Author:' : 'Authors:'}</strong>
                                <div className="authors-list">
                                  {formatAuthors(authors)}
                                </div>
                              </div>
                            )}
                            
                            {/* Other fields
                            {displayFields.length > 0 && (
                              <>
                                {displayFields.map(({ key, value }) => (
                                  <div key={key} className="result-field">
                                    <strong>{key}:</strong> <span>{value}</span>
                                  </div>
                                ))}
                              </>
                            )} */}
                          </div>
                        )
                      })() : (
                        <div className="result-content">
                          <p>Publication data not available for ID {result.document_id}</p>
                          <p className="debug-info">Row index: {result.document_id - 1}, Total rows: {publications.length}</p>
                          <p className="debug-info">Publications loaded: {publications.length > 0 ? 'Yes' : 'No'}</p>
                        </div>
                      )}
                    </div>
                  )
                })}
              </div>
            </div>
          )}

          {!loading && results.length === 0 && query && !error && (
            <div className="empty-state">
              <p>No results found. Try a different search query.</p>
            </div>
          )}
        </div>
      </main>

      <footer className="footer">
        <div className="container">
          <p>&copy; 2025 Brigham Young University - Ballard Center for Social Impact. All rights reserved.</p>
        </div>
      </footer>
    </div>
  )
}

export default App

