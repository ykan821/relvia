import { describe, expect, it } from 'vitest'
import {
  familyWordOf,
  formatColumnType,
  joinTypeText,
  splitTypeText,
  typeValueText,
  unsignedInHead,
  withTypeHeadStashed,
  withTypeParams,
  withUnsignedInHead,
} from './mysqlTypes'

describe('formatColumnType', () => {
  it('lowercases type names and modifiers without reordering them', () => {
    expect(formatColumnType('UNSIGNED BIGINT')).toBe('unsigned bigint')
    expect(formatColumnType('DECIMAL(10, 2) UNSIGNED')).toBe('decimal(10, 2) unsigned')
    expect(formatColumnType('varchar(255)')).toBe('varchar(255)')
    expect(formatColumnType('')).toBe('')
  })

  it('preserves member text, including quotes and parentheses', () => {
    expect(formatColumnType("ENUM('Pending','A)B','It''s OK')")).toBe("enum('Pending','A)B','It''s OK')")
    expect(formatColumnType("SET('Read','Write')")).toBe("set('Read','Write')")
    expect(formatColumnType("ENUM('Open'")).toBe("enum('Open'")
  })
})

describe('splitTypeText', () => {
  it('splits the parameters off the family', () => {
    expect(splitTypeText('varchar(255)')).toEqual({ head: 'varchar', params: '255' })
    expect(splitTypeText('decimal(10,2)')).toEqual({ head: 'decimal', params: '10,2' })
    expect(splitTypeText("enum('a','b')")).toEqual({ head: 'enum', params: "'a','b'" })
  })

  it('keeps a modifier after the parameters in the head', () => {
    expect(splitTypeText('int(10) unsigned')).toEqual({ head: 'int unsigned', params: '10' })
    expect(splitTypeText('varchar(30) character set latin1')).toEqual({
      head: 'varchar character set latin1',
      params: '30',
    })
  })

  it('leaves a type without parameters whole', () => {
    expect(splitTypeText('int unsigned')).toEqual({ head: 'int unsigned', params: null })
    expect(splitTypeText('')).toEqual({ head: '', params: null })
  })

  it('ignores parentheses inside quoted members', () => {
    expect(splitTypeText("enum('a(b)','c)')").params).toBe("'a(b)','c)'")
  })

  it('keeps unbalanced parameters in the Value part — malformed input stays editable', () => {
    expect(splitTypeText("enum('a','b")).toEqual({ head: 'enum', params: "'a','b" })
    expect(splitTypeText('decimal(10')).toEqual({ head: 'decimal', params: '10' })
  })
})

describe('joinTypeText', () => {
  it('places the parameters after the family word', () => {
    expect(joinTypeText('varchar', '255')).toBe('varchar(255)')
    expect(joinTypeText('int unsigned', '10')).toBe('int(10) unsigned')
  })

  it('leaves no parentheses for empty parameters', () => {
    expect(joinTypeText('varchar', '')).toBe('varchar')
    expect(joinTypeText('varchar', null)).toBe('varchar')
  })
})

describe('withTypeHeadStashed', () => {
  it('takes the parameters of a whole type typed into the Type cell', () => {
    expect(withTypeHeadStashed('varchar(255)', () => undefined)).toBe('varchar(255)')
  })

  it('fills the mainstream parameters for a family the row never carried', () => {
    expect(withTypeHeadStashed('varchar', () => undefined)).toBe('varchar(255)')
    expect(withTypeHeadStashed('decimal', () => undefined)).toBe('decimal(10,0)')
    expect(withTypeHeadStashed('text', () => undefined)).toBe('text')
  })

  it('restores the stashed parameters of a family the row carried before', () => {
    expect(withTypeHeadStashed('varchar', () => '80')).toBe('varchar(80)')
    // a null stash entry says the family stood bare — no mainstream fill
    expect(withTypeHeadStashed('varchar', () => null)).toBe('varchar')
  })

  it('folds a stashed member list into its storage form', () => {
    expect(withTypeHeadStashed('set', () => "'x,y',z")).toBe("set('x,y','z')")
  })
})

describe('familyWordOf', () => {
  it('names the first token, unsigned-agnostic', () => {
    expect(familyWordOf('int unsigned')).toBe('int')
    expect(familyWordOf('VARCHAR')).toBe('varchar')
    expect(familyWordOf('')).toBe('')
  })
})

describe('the Unsigned column helpers', () => {
  it('reads the token wherever it sits', () => {
    expect(unsignedInHead('int unsigned')).toBe(true)
    expect(unsignedInHead('unsigned bigint')).toBe(true)
    expect(unsignedInHead('bigint')).toBe(false)
    expect(unsignedInHead('')).toBe(false)
  })

  it('writes the token without touching the other words', () => {
    expect(withUnsignedInHead('int', true)).toBe('int unsigned')
    expect(withUnsignedInHead('int unsigned', false)).toBe('int')
    expect(withUnsignedInHead('bigint', true)).toBe('bigint unsigned')
    expect(withUnsignedInHead('varchar character set latin1', false)).toBe(
      'varchar character set latin1',
    )
  })
})

describe('withTypeParams', () => {
  it('replaces the parameters and keeps the head', () => {
    expect(withTypeParams('varchar(255)', '100')).toBe('varchar(100)')
    expect(withTypeParams('int unsigned', '10')).toBe('int(10) unsigned')
    expect(withTypeParams('varchar(255)', '')).toBe('varchar')
  })

  it('folds bare, double-quoted, and backtick-quoted member text into one storage form', () => {
    expect(withTypeParams("enum('a','b')", 'a,b,c')).toBe("enum('a','b','c')")
    expect(withTypeParams("enum('a','b')", '"a"')).toBe("enum('a')")
    expect(withTypeParams("enum('a','b')", '`a`,`b`')).toBe("enum('a','b')")
    expect(withTypeParams("set('read','write')", "'x,y',z")).toBe("set('x,y','z')")
    expect(withTypeParams("enum('a','b')", 'it\'s')).toBe("enum('it''s')")
  })
})

describe('typeValueText', () => {
  it('paints plain member lists bare', () => {
    expect(typeValueText("enum('a','b','c')")).toBe('a,b,c')
    expect(typeValueText("set('read','write')")).toBe('read,write')
  })

  it('keeps the quoted form when a member cannot survive bare', () => {
    expect(typeValueText("enum('x,y','z')")).toBe("'x,y','z'")
    expect(typeValueText("enum('a(b)','c)')")).toBe("'a(b)','c)'")
    expect(typeValueText("enum('','one')")).toBe("'','one'")
    expect(typeValueText("enum('it''s')")).toBe("'it''s'")
  })

  it('passes non-member parameters through', () => {
    expect(typeValueText('varchar(255)')).toBe('255')
    expect(typeValueText('int unsigned')).toBe('')
  })
})
