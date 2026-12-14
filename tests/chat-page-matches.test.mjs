import assert from 'node:assert/strict'
import test from 'node:test'
import { matchPageAnswer, answerDestinations } from '../src/lib/chatPageMatches.mjs'
import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import ChatMarkdown from '../src/components/ChatMarkdown.mjs'

const matchPageTerms = (...args) => matchPageAnswer(...args).terms

test('automatic focus follows the question, not an incidental word or a secondary hint', () => {
  const text = 'Kafka\nRedis\nDistributed Systems'
  assert.equal(matchPageAnswer(text, text, ['Redis'], 'What about Kafka?').autoTerm, 'Kafka')
  assert.equal(matchPageAnswer(text, text, ['Redis']).autoTerm, 'Redis')
  assert.equal(matchPageAnswer(text, text).autoTerm, 'Distributed Systems')
  assert.equal(matchPageAnswer('He uses Redis.', text).autoTerm, null)
  assert.equal(matchPageAnswer('He uses Java.', text, ['Kafka']).autoTerm, null)
  assert.equal(matchPageAnswer('了解分布式系统', '分布式系统').autoTerm, '分布式系统')
})

test('only exact terms in the answer and page qualify; prefer complete phrases', () => {
  assert.deepEqual(matchPageTerms('He is a **Software Engineer**.', 'SOFTWARE ENGINEER\nEngineer'), ['SOFTWARE ENGINEER'])
  assert.deepEqual(matchPageTerms('JavaScript is a language.', 'Java\nScript', ['Java']), [])
  assert.deepEqual(matchPageTerms('Yuqi Guo works on his projects.', 'Yuqi Guo\nHis projects'), [])
  assert.deepEqual(matchPageTerms('These are private.', 'Kafka', ['Kafka']), [])
  assert.deepEqual(matchPageTerms('这里使用分布式系统。', '分布式系统'), ['分布式系统'])
})

test('URL, code and non-adjacent text do not invent references', () => {
  assert.deepEqual(matchPageTerms('[Visit](https://test.site/Kafka) and `Redis` or ```PostgreSQL```', 'Kafka Redis PostgreSQL'), [])
  assert.deepEqual(matchPageTerms('event streaming', 'event\nstreaming'), [])
  assert.deepEqual(matchPageTerms('Visit https://test.site/Kafka', 'Kafka'), [])
})

test('navigation stays short and prioritizes agent terms that also appear in the prose', () => {
  const page = 'Kafka\nRedis\nPostgreSQL\nKubernetes\nKafka'
  const terms = matchPageTerms(page, page, ['Redis'])
  assert.deepEqual(terms, ['Redis', 'PostgreSQL', 'Kubernetes'])
  assert.equal(matchPageTerms(page, page, [], 'What about Kafka?')[0], 'Kafka')
})

test('two inline actions only, including bold text, without altering links, code or repeats', () => {
  const content = '[Kafka](/example) `Redis` and **Kafka**. Redis, Kafka and Java.'
  const render = streaming => renderToStaticMarkup(React.createElement(ChatMarkdown, {
    content, streaming, pageTerms:['Kafka', 'Redis', 'Java'],
  }))
  const html = render(false)
  assert.match(html, /<a href="\/example">Kafka<\/a>/)
  assert.match(html, /<strong><button value="Kafka">Kafka<\/button><\/strong>/)
  assert.equal((html.match(/<button/g) || []).length, 2)
  assert.doesNotMatch(render(true), /<button/)
})

test('other destinations are public same-site evidence or known homepage sections', () => {
  const links = answerDestinations('Here are the Kafka projects.', [
    {title:'Kafka',url:'/admin/kafka'}, {title:'Kafka',url:'https://example.com/blog-single/bad'},
    {title:'Kafka',url:'/work-single/private',sourceRequiresLogin:true},
    {title:'Kafka',url:'/blog-single/current'}, {title:'Kafka',url:'/work-single/next?token=1'},
    {title:'Kafka',url:'https://www.yuqi.site/work-single/next'},
  ], '/blog-single/current')
  assert.deepEqual(links.map(item => item.href), ['/work-single/next', '/#tour-projects'])
})
